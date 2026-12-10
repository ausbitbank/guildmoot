import { fetchGithub, type CommitCursor } from './adapters/github'
import { fetchGithubCi } from './adapters/github-ci'
import { fetchHive } from './adapters/hive'
import { fetchRss } from './adapters/rss'
import { fetchXProfile } from './adapters/x'
import { loadSourcesConfig } from './config'
import { deliver } from './deliver'
import { DigestService } from './digest'
import { startHttp } from './http'
import { isLogLevel, Logger } from './logger'
import { Queue } from './queue'
import { Store } from './store'
import type { Announcement, QueuedItem, Source } from './types'

function commitCursorKey(source: Source): string | undefined {
  if (source.type !== 'github' || source.groupCommits === false) return undefined
  return `commits.${source.id}.${source.branch ?? 'main'}`
}

function readCommitCursor(value: string | undefined): CommitCursor | undefined {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(value) as { sha?: unknown; date?: unknown }
    if (typeof parsed.sha === 'string' && parsed.sha.length > 0) {
      return { sha: parsed.sha, date: typeof parsed.date === 'string' ? parsed.date : undefined }
    }
  } catch {
    // A corrupt cursor falls back to the full group rather than going silent.
  }
  return undefined
}

/** Persist the newest grouped commit so the next poll only posts newer work. */
function saveCommitCursor(store: Store, key: string | undefined, items: Announcement[]): void {
  if (!key) return
  const item = items.find((entry) => entry.externalId.startsWith('commits:'))
  if (!item) return
  const sha = item.externalId.slice(item.externalId.lastIndexOf(':') + 1)
  store.set(key, JSON.stringify({ sha, date: item.publishedAt }))
}

async function main(): Promise<void> {
  const startedAt = Date.now()
  const config = loadSourcesConfig(process.env.SOURCES_CONFIG ?? './sources.json')
  const level = process.env.LOG_LEVEL ?? 'info'
  const log = new Logger(isLogLevel(level) ? level : 'info')
  const store = new Store(process.env.SOURCES_DATABASE ?? config.databasePath)
  const queue = new Queue(store, config.minGapSeconds, config.maxAttempts)
  const digests = new DigestService(config.digests, store, queue, log, {
    botUrl: config.bot.url,
    botToken: config.bot.token,
    githubToken: process.env.GITHUB_TOKEN,
  })

  let http: ReturnType<typeof startHttp> | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let drainTimer: ReturnType<typeof setInterval> | undefined
  let digestTimer: ReturnType<typeof setInterval> | undefined
  let polling = false
  let draining = false

  async function fetchFor(source: Source, commitCursor?: CommitCursor): Promise<Announcement[]> {
    switch (source.type) {
      case 'rss':
        return fetchRss(source)
      case 'x':
        return fetchXProfile(source)
      case 'github':
        return fetchGithub(source, { token: process.env.GITHUB_TOKEN, env: process.env, commitCursor })
      case 'hive':
        return fetchHive(source)
      case 'github-ci':
        return fetchGithubCi(source, { token: process.env.GITHUB_TOKEN, env: process.env })
      default:
        return []
    }
  }

  async function pollAll(options: { source?: string; backfill?: boolean } = {}): Promise<{ polled: number; queued: number; failed: number }> {
    if (polling) return { polled: 0, queued: 0, failed: 0 }
    polling = true
    let queued = 0
    let failed = 0
    let polled = 0
    try {
      for (const source of config.sources) {
        if (source.enabled === false) continue
        if (source.type === 'webhook' || source.type === 'github-webhook') continue
        if (options.source && options.source !== 'all' && options.source !== source.type && options.source !== source.id) continue
        polled += 1
        try {
          const cursorKey = commitCursorKey(source)
          const commitCursor = cursorKey ? readCommitCursor(store.get(cursorKey)) : undefined
          const items = await fetchFor(source, commitCursor)
          const baselineKey = `baseline.${source.id}`
          const baseline = !options.backfill && !store.get(baselineKey) && (source.baseline ?? config.baselineOnFirstRun)
          if (baseline) {
            const count = store.markBaseline(items)
            store.set(baselineKey, new Date().toISOString())
            saveCommitCursor(store, cursorKey, items)
            log.info(`Baselined ${source.id}: ${count} existing item(s) skipped`)
            store.delete(`poll.error.${source.id}`)
            continue
          }
          let count = 0
          for (const item of items) {
            if (queue.enqueue(item).queued) count += 1
          }
          saveCommitCursor(store, cursorKey, items)
          queued += count
          store.delete(`poll.error.${source.id}`)
          log.info(`Polled ${source.id}: ${items.length} item(s), ${count} queued`)
        } catch (error) {
          failed += 1
          const message = error instanceof Error ? error.message : String(error)
          log.error(`Poll ${source.id} failed: ${message}`)
          store.set(`poll.error.${source.id}`, message.slice(0, 500))
          store.set('poll.lastError', `${source.id}: ${message}`.slice(0, 500))
        }
      }
      store.set('poll.lastAt', new Date().toISOString())
    } finally {
      polling = false
    }
    await maybeAlert('poll', failed > 0)
    return { polled, queued, failed }
  }

  async function deliverQueue(items: QueuedItem[]): Promise<{ delivered: number; failed: number }> {
    let delivered = 0
    let failed = 0
    for (const item of items) {
      const result = await deliver(item, { baseUrl: config.bot.url, token: config.bot.token })
      if (result.ok) {
        queue.markSent(item)
        delivered += 1
        store.set('delivery.lastAt', new Date().toISOString())
        store.delete('delivery.failures')
        log.info(`Delivered ${item.source}/${item.externalId}`)
      } else {
        failed += 1
        const error = result.error ?? 'unknown error'
        let action: 'retry' | 'dead' = 'dead'
        if (result.retry) action = queue.markFailed(item, error)
        else queue.markDead(item, error)
        log.error(`Delivery ${item.source}/${item.externalId} failed (${action}): ${error}`)
      }
    }
    const failures = Number(store.get('delivery.failures') ?? '0') + failed
    store.set('delivery.failures', String(failures))
    if (failed > 0) store.set('delivery.lastError', new Date().toISOString())
    await maybeAlert('delivery', failed > 0)
    return { delivered, failed }
  }

  async function drain(): Promise<void> {
    if (draining) return
    draining = true
    try {
      await deliverQueue(queue.drain(config.maxPerRun))
    } finally {
      draining = false
    }
  }

  async function flush(limit = 25): Promise<{ delivered: number; failed: number }> {
    if (draining) return { delivered: 0, failed: 0 }
    draining = true
    try {
      return await deliverQueue(queue.flush(limit))
    } finally {
      draining = false
    }
  }

  /**
   * Posts at most one ops alert per cooldown once consecutive failures reach the
   * configured threshold. Alerts are ordinary queued announcements, so they use
   * the same dedupe and retry path. Poll and delivery streaks are tracked
   * separately so a healthy poll does not hide a broken delivery.
   */
  async function maybeAlert(scope: 'poll' | 'delivery', hadFailure: boolean): Promise<void> {
    const alerts = config.alerts
    const key = `alerts.failures.${scope}`
    if (!hadFailure) {
      store.set(key, '0')
      return
    }
    const consecutive = Number(store.get(key) ?? '0') + 1
    store.set(key, String(consecutive))
    if (!alerts?.channelKey) return
    if (consecutive < (alerts.afterFailures ?? 3)) return
    const last = store.get(`alerts.lastAt.${scope}`)
    const cooldownMs = (alerts.cooldownSeconds ?? 3600) * 1000
    if (last && Date.now() - Date.parse(last) < cooldownMs) return
    store.set(`alerts.lastAt.${scope}`, new Date().toISOString())
    store.set(key, '0')
    const detail =
      scope === 'poll'
        ? (store.get('poll.lastError') ?? 'see logs')
        : (store.get('delivery.lastError') ?? 'see logs')
    queue.enqueue({
      source: 'ops',
      externalId: `ops:alert:${scope}:${new Date().toISOString()}`,
      title: `Sources are failing (${scope})`,
      summary: `${consecutive} consecutive ${scope} failure(s). Last error: ${detail.slice(0, 300)}`,
      channelKey: alerts.channelKey,
      kind: 'announcement',
    })
  }

  if (config.http.enabled) {
    http = startHttp({ config, store, queue, log, startedAt, digests, sync: pollAll, flush })
  }

  await pollAll()
  await drain()
  await digests.runDue().catch((error: unknown) => log.error('Digest run failed', error))
  pollTimer = setInterval(() => {
    void pollAll().catch((error: unknown) => log.error('Poll loop failed', error))
  }, config.pollSeconds * 1000)
  drainTimer = setInterval(() => {
    void drain().catch((error: unknown) => log.error('Drain loop failed', error))
  }, config.drainSeconds * 1000)
  digestTimer = setInterval(() => {
    void digests.runDue().catch((error: unknown) => log.error('Digest loop failed', error))
  }, 60_000)

  const shutdown = () => {
    log.info('Shutting down')
    if (pollTimer) clearInterval(pollTimer)
    if (drainTimer) clearInterval(drainTimer)
    if (digestTimer) clearInterval(digestTimer)
    http?.stop()
    store.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  log.info(`Sources ready: ${config.sources.length} configured, polling every ${config.pollSeconds}s`)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
