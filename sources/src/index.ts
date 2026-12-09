import { fetchGithub } from './adapters/github'
import { fetchRss } from './adapters/rss'
import { fetchXProfile } from './adapters/x'
import { loadSourcesConfig } from './config'
import { deliver } from './deliver'
import { DigestService } from './digest'
import { startHttp } from './http'
import { isLogLevel, Logger } from './logger'
import { Queue } from './queue'
import { Store } from './store'

async function main(): Promise<void> {
  const startedAt = Date.now()
  const config = loadSourcesConfig(process.env.SOURCES_CONFIG ?? './sources.json')
  const level = process.env.LOG_LEVEL ?? 'info'
  const log = new Logger(isLogLevel(level) ? level : 'info')
  const store = new Store(process.env.SOURCES_DATABASE ?? config.databasePath)
  const queue = new Queue(store, config.minGapSeconds, config.maxAttempts)
  const digests = new DigestService(config.digests, store, queue, log)

  let http: ReturnType<typeof startHttp> | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let drainTimer: ReturnType<typeof setInterval> | undefined
  let digestTimer: ReturnType<typeof setInterval> | undefined
  let polling = false
  let draining = false

  async function pollAll(): Promise<void> {
    if (polling) return
    polling = true
    try {
      for (const source of config.sources) {
        if (source.enabled === false || source.type === 'webhook') continue
        try {
          const items =
            source.type === 'rss'
              ? await fetchRss(source)
              : source.type === 'x'
                ? await fetchXProfile(source)
                : await fetchGithub(source, { token: process.env.GITHUB_TOKEN, env: process.env })
          const baselineKey = `baseline.${source.id}`
          const baseline = !store.get(baselineKey) && (source.baseline ?? config.baselineOnFirstRun)
          if (baseline) {
            const count = store.markBaseline(items)
            store.set(baselineKey, new Date().toISOString())
            log.info(`Baselined ${source.id}: ${count} existing item(s) skipped`)
            continue
          }
          let queued = 0
          for (const item of items) {
            if (queue.enqueue(item).queued) queued += 1
          }
          log.info(`Polled ${source.id}: ${items.length} item(s), ${queued} queued`)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          log.error(`Poll ${source.id} failed: ${message}`)
          store.set(`poll.error.${source.id}`, message.slice(0, 500))
        }
      }
      store.set('poll.lastAt', new Date().toISOString())
    } finally {
      polling = false
    }
  }

  async function drain(): Promise<void> {
    if (draining) return
    draining = true
    try {
      const items = queue.drain(config.maxPerRun)
      for (const item of items) {
        const result = await deliver(item, { baseUrl: config.bot.url, token: config.bot.token })
        if (result.ok) {
          queue.markSent(item)
          store.set('delivery.lastAt', new Date().toISOString())
          log.info(`Delivered ${item.source}/${item.externalId}`)
        } else {
          const error = result.error ?? 'unknown error'
          let action: 'retry' | 'dead' = 'dead'
          if (result.retry) action = queue.markFailed(item, error)
          else queue.markDead(item, error)
          log.error(`Delivery ${item.source}/${item.externalId} failed (${action}): ${error}`)
        }
      }
    } finally {
      draining = false
    }
  }

  if (config.http.enabled) {
    http = startHttp({ config, store, queue, log, startedAt })
  }

  await pollAll()
  await drain()
  digests.runDue()
  pollTimer = setInterval(() => {
    void pollAll().catch((error: unknown) => log.error('Poll loop failed', error))
  }, config.pollSeconds * 1000)
  drainTimer = setInterval(() => {
    void drain().catch((error: unknown) => log.error('Drain loop failed', error))
  }, config.drainSeconds * 1000)
  digestTimer = setInterval(() => {
    try {
      digests.runDue()
    } catch (error) {
      log.error('Digest loop failed', error)
    }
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
