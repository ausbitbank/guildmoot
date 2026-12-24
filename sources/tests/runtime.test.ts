import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { DigestService } from '../src/digest'
import { Logger } from '../src/logger'
import { Queue } from '../src/queue'
import { SourcesRuntime } from '../src/runtime'
import { Store } from '../src/store'
import type { RssSource, SourcesConfig } from '../src/types'

const realFetch = globalThis.fetch

function installFetch(handler: (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>): void {
  globalThis.fetch = Object.assign(handler, { preconnect: realFetch.preconnect })
}

function feed(id: string, title = `Post ${id}`): string {
  return `<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Feed</title>
    <link>https://example.test</link>
    <description>Feed</description>
    <item>
      <title>${title}</title>
      <link>https://example.test/${id}</link>
      <guid>guid-${id}</guid>
      <pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate>
      <description>Summary ${id}</description>
    </item>
  </channel>
</rss>`
}

function rssSource(id: string, url: string, pollSeconds?: number): RssSource {
  return {
    id,
    type: 'rss',
    url,
    channelKey: 'news',
    ...(pollSeconds === undefined ? {} : { pollSeconds }),
  }
}

function configWith(sources: RssSource[]): SourcesConfig {
  return {
    schemaVersion: 1,
    bot: { url: 'http://127.0.0.1:1', token: 'unused', defaultChannelKey: 'news' },
    http: { enabled: false, host: '127.0.0.1', port: 0 },
    databasePath: ':memory:',
    pollSeconds: 300,
    drainSeconds: 30,
    minGapSeconds: 0,
    maxPerRun: 5,
    maxAttempts: 3,
    baselineOnFirstRun: false,
    sources,
    digests: [],
  }
}

class StartTracker {
  private started = 0
  private readonly waiters: (() => void)[] = []

  notifyStart(): void {
    this.started += 1
    for (const wake of this.waiters.splice(0)) wake()
  }

  get count(): number {
    return this.started
  }

  async waitFor(count: number): Promise<void> {
    while (this.started < count) {
      const gate = Promise.withResolvers<void>()
      this.waiters.push(gate.resolve)
      await gate.promise
    }
  }
}

let store: Store
let queue: Queue

beforeEach(() => {
  store = Store.open(':memory:')
  queue = new Queue(store, 0, 3)
})

afterEach(() => {
  globalThis.fetch = realFetch
  setSystemTime()
  store.close()
})

function runtimeFor(config: SourcesConfig): SourcesRuntime {
  const digests = new DigestService(config.digests, store, queue, { info: () => {}, warn: () => {} })
  return new SourcesRuntime(config, store, queue, digests, new Logger('error'))
}

describe('source polling cadence', () => {
  test('polls only due sources, tracks health, and lets manual sync bypass due time', async () => {
    const tick = Date.parse('2026-12-24T22:00:00.000Z')
    setSystemTime(tick)
    const fetched: string[] = []
    installFetch(async (input) => {
      const url = String(input)
      const name = new URL(url).pathname.slice(1)
      fetched.push(name)
      if (name === 'fast') setSystemTime(Date.now() + 1_000)
      return new Response(feed('one'), { status: 200, headers: { 'content-type': 'application/xml' } })
    })
    store.set('poll.nextDue.fast', new Date(tick - 1_000).toISOString())
    store.set('poll.nextDue.slow', new Date(tick + 600_000).toISOString())
    const runtime = runtimeFor(
      configWith([rssSource('fast', 'https://feeds.test/fast', 30), rssSource('slow', 'https://feeds.test/slow', 600)]),
    )

    const first = await runtime.pollAll()
    expect(first).toMatchObject({ polled: 1, queued: 1 })
    expect(fetched).toEqual(['fast'])
    expect(store.get('poll.nextDue.fast')).toBe(new Date(tick + 30_000).toISOString())

    expect(await runtime.pollAll()).toEqual({ polled: 0, queued: 0, failed: 0 })
    store.set('poll.nextDue.fast', new Date(Date.now() + 600_000).toISOString())
    expect(await runtime.pollAll({ source: 'fast' })).toMatchObject({ polled: 1, queued: 0 })

    const health = runtime.health()
    expect(health.fast).toMatchObject({
      id: 'fast',
      type: 'rss',
      pollSeconds: 30,
      lastStatus: 'ok',
      lastError: null,
    })
    expect(typeof health.fast?.lastDurationMs).toBe('number')
    expect(health.fast?.lastAttemptAt).toBeTruthy()
    expect(health.fast?.nextDueAt).toBeTruthy()
    expect(health.slow).toMatchObject({ pollSeconds: 600, lastStatus: 'never' })
  })

  test('polls a source when the tick lands just before its due time', async () => {
    setSystemTime(Date.parse('2026-12-24T22:00:00.500Z'))
    installFetch(async () => new Response(feed('due'), { status: 200, headers: { 'content-type': 'application/xml' } }))
    store.set('poll.nextDue.due', '2026-12-24T22:00:01.000Z')
    const runtime = runtimeFor(configWith([rssSource('due', 'https://feeds.test/due', 30)]))
    expect(await runtime.pollAll()).toMatchObject({ polled: 1, queued: 1 })
  })

  test('schedules queued polls from the tick rather than worker start', async () => {
    const tick = Date.parse('2026-12-24T22:00:00.000Z')
    setSystemTime(tick)
    const tracker = new StartTracker()
    const releases: (() => void)[] = []
    installFetch(async (input) => {
      const name = new URL(String(input)).pathname.slice(1)
      tracker.notifyStart()
      if (name !== 'queued') {
        const gate = Promise.withResolvers<void>()
        releases.push(gate.resolve)
        await gate.promise
      }
      return new Response(feed(name), { status: 200, headers: { 'content-type': 'application/xml' } })
    })
    const runtime = runtimeFor(
      configWith([
        rssSource('first', 'https://feeds.test/first', 30),
        rssSource('second', 'https://feeds.test/second', 30),
        rssSource('queued', 'https://feeds.test/queued', 30),
      ]),
    )

    const running = runtime.pollAll()
    await tracker.waitFor(2)
    setSystemTime(tick + 5_000)
    releases.shift()?.()
    await tracker.waitFor(3)
    releases.shift()?.()
    await running

    const nextDue = Date.parse(store.get('poll.nextDue.queued')!)
    expect(nextDue).toBe(tick + 30_000)
    expect(Date.parse(store.get('poll.nextDue.first')!)).toBe(nextDue)
    expect(Date.parse(store.get('poll.lastAttempt.queued')!)).toBe(tick + 5_000)
  })

  test('reports poll errors in source health', async () => {
    installFetch(async () => {
      throw new Error('feed offline')
    })
    const runtime = runtimeFor(configWith([rssSource('broken', 'https://feeds.test/broken', 45)]))
    expect(await runtime.pollAll()).toMatchObject({ polled: 1, failed: 1 })
    expect(runtime.health().broken).toMatchObject({
      pollSeconds: 45,
      lastStatus: 'error',
      lastError: 'feed offline',
    })
    expect(store.get('poll.nextDue.broken')).toBeTruthy()
  })

  test('bounds concurrency to two polls at a time', async () => {
    const releases: (() => void)[] = []
    const tracker = new StartTracker()
    let active = 0
    let maxActive = 0
    installFetch(async (input) => {
      tracker.notifyStart()
      active += 1
      maxActive = Math.max(maxActive, active)
      const gate = Promise.withResolvers<void>()
      releases.push(gate.resolve)
      await gate.promise
      active -= 1
      const name = new URL(String(input)).pathname.slice(1)
      return new Response(feed(name), { status: 200, headers: { 'content-type': 'application/xml' } })
    })
    const runtime = runtimeFor(
      configWith([
        rssSource('one', 'https://feeds.test/one'),
        rssSource('two', 'https://feeds.test/two'),
        rssSource('three', 'https://feeds.test/three'),
        rssSource('four', 'https://feeds.test/four'),
      ]),
    )
    const running = runtime.pollAll()
    await tracker.waitFor(2)
    expect(maxActive).toBe(2)
    releases.shift()?.()
    await tracker.waitFor(3)
    expect(maxActive).toBe(2)
    releases.shift()?.()
    await tracker.waitFor(4)
    expect(maxActive).toBe(2)
    while (releases.length > 0) releases.shift()?.()
    expect(await running).toMatchObject({ polled: 4, failed: 0 })
    expect(maxActive).toBe(2)
  })

  test('skips a source while its previous poll is still in flight', async () => {
    const releases: (() => void)[] = []
    const tracker = new StartTracker()
    installFetch(async () => {
      tracker.notifyStart()
      const gate = Promise.withResolvers<void>()
      releases.push(gate.resolve)
      await gate.promise
      return new Response(feed('one'), { status: 200, headers: { 'content-type': 'application/xml' } })
    })
    const runtime = runtimeFor(configWith([rssSource('slow', 'https://feeds.test/slow', 30)]))
    const first = runtime.pollAll()
    await tracker.waitFor(1)
    expect(await runtime.pollAll({ source: 'slow' })).toEqual({ polled: 0, queued: 0, failed: 0 })
    releases.shift()?.()
    expect(await first).toMatchObject({ polled: 1, queued: 1 })
    expect(tracker.count).toBe(1)
  })
})
