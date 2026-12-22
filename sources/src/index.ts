import { loadSourcesConfig } from './config'
import { DigestService } from './digest'
import { startHttp } from './http'
import { isLogFormat, isLogLevel, Logger } from './logger'
import { Queue } from './queue'
import { SourcesRuntime } from './runtime'
import { Store } from './store'

async function main(): Promise<void> {
  const startedAt = Date.now()
  const config = loadSourcesConfig(process.env.SOURCES_CONFIG ?? './sources.json')
  const level = process.env.LOG_LEVEL ?? 'info'
  const format = process.env.LOG_FORMAT ?? 'text'
  const log = new Logger(isLogLevel(level) ? level : 'info', isLogFormat(format) ? format : 'text')
  const store = Store.open(process.env.SOURCES_DATABASE ?? config.databasePath)
  const queue = new Queue(store, config.minGapSeconds, config.maxAttempts)
  const digests = new DigestService(config.digests, store, queue, log, {
    botUrl: config.bot.url,
    botToken: config.bot.token,
    githubToken: process.env.GITHUB_TOKEN,
    alerts: config.alerts,
  })
  const runtime = new SourcesRuntime(config, store, queue, digests, log)

  let http: ReturnType<typeof startHttp> | undefined
  if (config.http.enabled) {
    http = startHttp({
      config,
      store,
      queue,
      log,
      startedAt,
      digests,
      sync: (input) => runtime.pollAll(input),
      flush: (limit) => runtime.flush(limit),
    })
  }

  runtime.start()

  const shutdown = () => {
    log.info('Shutting down')
    runtime.stop()
    http?.stop()
    store.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
