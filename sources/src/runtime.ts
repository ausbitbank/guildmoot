import { fetchGithub, type CommitCursor } from './adapters/github'
import { fetchGithubCi } from './adapters/github-ci'
import { fetchHive } from './adapters/hive'
import { fetchRss } from './adapters/rss'
import { fetchXProfile } from './adapters/x'
import { deliver } from './deliver'
import type { DigestService } from './digest'
import type { Logger } from './logger'
import type { Queue } from './queue'
import type { Store } from './store'
import type { Announcement, QueuedItem, Source, SourcesConfig } from './types'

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

/**
 * Poll, delivery, alerting and timer ownership. Keeping this out of main()
 * makes the loops independently observable and keeps startup order explicit.
 */
export class SourcesRuntime {
  private polling = false
  private draining = false
  private readonly timers: ReturnType<typeof setInterval>[] = []

  constructor(
    private readonly config: SourcesConfig,
    private readonly store: Store,
    private readonly queue: Queue,
    private readonly digests: DigestService,
    private readonly log: Logger,
    private readonly env: Record<string, string | undefined> = process.env,
  ) {}

  private async fetchFor(source: Source, commitCursor?: CommitCursor): Promise<Announcement[]> {
    switch (source.type) {
      case 'rss':
        return fetchRss(source)
      case 'x':
        return fetchXProfile(source)
      case 'github':
        return fetchGithub(source, { token: this.env.GITHUB_TOKEN, env: this.env, commitCursor })
      case 'hive':
        return fetchHive(source)
      case 'github-ci':
        return fetchGithubCi(source, { token: this.env.GITHUB_TOKEN, env: this.env })
      default:
        return []
    }
  }

  async pollAll(
    options: { source?: string; backfill?: boolean } = {},
  ): Promise<{ polled: number; queued: number; failed: number }> {
    if (this.polling) return { polled: 0, queued: 0, failed: 0 }
    this.polling = true
    let queued = 0
    let failed = 0
    let polled = 0
    try {
      for (const source of this.config.sources) {
        if (source.enabled === false) continue
        if (source.type === 'webhook' || source.type === 'github-webhook') continue
        if (
          options.source &&
          options.source !== 'all' &&
          options.source !== source.type &&
          options.source !== source.id
        )
          continue
        polled += 1
        try {
          const cursorKey = commitCursorKey(source)
          const commitCursor = cursorKey ? readCommitCursor(this.store.get(cursorKey)) : undefined
          const items = await this.fetchFor(source, commitCursor)
          const baselineKey = `baseline.${source.id}`
          const baseline =
            !options.backfill && !this.store.get(baselineKey) && (source.baseline ?? this.config.baselineOnFirstRun)
          if (baseline) {
            const count = this.store.markBaseline(items)
            this.store.set(baselineKey, new Date().toISOString())
            saveCommitCursor(this.store, cursorKey, items)
            this.log.info(`Baselined ${source.id}: ${count} existing item(s) skipped`)
            this.store.delete(`poll.error.${source.id}`)
            continue
          }
          let count = 0
          for (const item of items) {
            if (this.queue.enqueue(item).queued) count += 1
          }
          saveCommitCursor(this.store, cursorKey, items)
          queued += count
          this.store.delete(`poll.error.${source.id}`)
          this.log.info(`Polled ${source.id}: ${items.length} item(s), ${count} queued`)
        } catch (error) {
          failed += 1
          const message = error instanceof Error ? error.message : String(error)
          this.log.error(`Poll ${source.id} failed: ${message}`)
          this.store.set(`poll.error.${source.id}`, message.slice(0, 500))
          this.store.set('poll.lastError', `${source.id}: ${message}`.slice(0, 500))
        }
      }
      this.store.set('poll.lastAt', new Date().toISOString())
    } finally {
      this.polling = false
    }
    await this.maybeAlert('poll', failed > 0)
    return { polled, queued, failed }
  }

  private async deliverQueue(items: QueuedItem[]): Promise<{ delivered: number; failed: number }> {
    let delivered = 0
    let failed = 0
    for (const item of items) {
      const result = await deliver(item, { baseUrl: this.config.bot.url, token: this.config.bot.token })
      if (result.ok) {
        this.queue.markSent(item)
        delivered += 1
        this.store.set('delivery.lastAt', new Date().toISOString())
        this.store.delete('delivery.failures')
        this.log.info(`Delivered ${item.source}/${item.externalId}`)
      } else {
        failed += 1
        const error = result.error ?? 'unknown error'
        let action: 'retry' | 'dead' = 'dead'
        if (result.retry) action = this.queue.markFailed(item, error)
        else this.queue.markDead(item, error)
        this.log.error(`Delivery ${item.source}/${item.externalId} failed (${action}): ${error}`)
      }
    }
    const failures = Number(this.store.get('delivery.failures') ?? '0') + failed
    this.store.set('delivery.failures', String(failures))
    if (failed > 0) this.store.set('delivery.lastError', new Date().toISOString())
    await this.maybeAlert('delivery', failed > 0)
    return { delivered, failed }
  }

  async drain(): Promise<void> {
    if (this.draining) return
    this.draining = true
    try {
      await this.deliverQueue(this.queue.drain(this.config.maxPerRun))
    } finally {
      this.draining = false
    }
  }

  async flush(limit = 25): Promise<{ delivered: number; failed: number }> {
    if (this.draining) return { delivered: 0, failed: 0 }
    this.draining = true
    try {
      return await this.deliverQueue(this.queue.flush(limit))
    } finally {
      this.draining = false
    }
  }

  /**
   * Posts at most one ops alert per cooldown once consecutive failures reach the
   * configured threshold. Alerts are ordinary queued announcements, so they use
   * the same dedupe and retry path. Poll and delivery streaks are tracked
   * separately so a healthy poll does not hide a broken delivery.
   */
  private async maybeAlert(scope: 'poll' | 'delivery', hadFailure: boolean): Promise<void> {
    const alerts = this.config.alerts
    const key = `alerts.failures.${scope}`
    if (!hadFailure) {
      this.store.set(key, '0')
      return
    }
    const consecutive = Number(this.store.get(key) ?? '0') + 1
    this.store.set(key, String(consecutive))
    if (!alerts?.channelKey) return
    if (consecutive < (alerts.afterFailures ?? 3)) return
    const last = this.store.get(`alerts.lastAt.${scope}`)
    const cooldownMs = (alerts.cooldownSeconds ?? 3600) * 1000
    if (last && Date.now() - Date.parse(last) < cooldownMs) return
    this.store.set(`alerts.lastAt.${scope}`, new Date().toISOString())
    this.store.set(key, '0')
    const detail =
      scope === 'poll'
        ? (this.store.get('poll.lastError') ?? 'see logs')
        : (this.store.get('delivery.lastError') ?? 'see logs')
    this.queue.enqueue({
      source: 'ops',
      externalId: `ops:alert:${scope}:${new Date().toISOString()}`,
      title: `Sources are failing (${scope})`,
      summary: `${consecutive} consecutive ${scope} failure(s). Last error: ${detail.slice(0, 300)}`,
      channelKey: alerts.channelKey,
      kind: 'announcement',
    })
  }

  /** Initial pass, then background loops. */
  start(): void {
    void this.pollAll()
    void this.drain()
    void this.digests.runDue().catch((error: unknown) => this.log.error('Digest run failed', error))
    this.timers.push(
      setInterval(() => {
        void this.pollAll().catch((error: unknown) => this.log.error('Poll loop failed', error))
      }, this.config.pollSeconds * 1000),
      setInterval(() => {
        void this.drain().catch((error: unknown) => this.log.error('Drain loop failed', error))
      }, this.config.drainSeconds * 1000),
      setInterval(() => {
        void this.digests.runDue().catch((error: unknown) => this.log.error('Digest loop failed', error))
      }, 60_000),
    )
    this.log.info(`Sources ready: ${this.config.sources.length} configured, polling every ${this.config.pollSeconds}s`)
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer)
    this.timers.length = 0
  }
}
