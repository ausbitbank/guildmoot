import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { startHttp } from '../src/http'
import { Logger } from '../src/logger'
import { Queue } from '../src/queue'
import { Store } from '../src/store'
import type { SourcesConfig } from '../src/types'

const TOKEN = 'test-token'

function config(): SourcesConfig {
  return {
    schemaVersion: 1,
    bot: { url: 'http://127.0.0.1:1', token: 'unused', defaultChannelKey: 'announcements' },
    http: { enabled: true, host: '127.0.0.1', port: 0 },
    databasePath: ':memory:',
    pollSeconds: 300,
    drainSeconds: 30,
    minGapSeconds: 0,
    maxPerRun: 5,
    maxAttempts: 5,
    baselineOnFirstRun: false,
    sources: [
      {
        id: 'site',
        type: 'webhook',
        path: '/hooks/site',
        tokenEnv: 'SITE_WEBHOOK_TOKEN',
        channelKey: 'news',
        native: true,
      },
    ],
    digests: [],
  }
}

let store: Store
let server: ReturnType<typeof startHttp>
let base: string

beforeEach(() => {
  process.env.SITE_WEBHOOK_TOKEN = TOKEN
  store = Store.open(':memory:')
  const queue = new Queue(store, 0, 5)
  server = startHttp({
    config: config(),
    store,
    queue,
    log: new Logger('error'),
    startedAt: Date.now(),
  })
  base = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  delete process.env.SITE_WEBHOOK_TOKEN
})

function post(body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${base}/hooks/site`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

describe('webhook API', () => {
  test('reports health without the queue needing the bot', async () => {
    const response = await fetch(`${base}/health`, { headers: { 'x-request-id': 'trace-1' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('x-request-id')).toBe('trace-1')
    const body = (await response.json()) as Record<string, unknown>
    expect(body.ok).toBe(true)
    expect(body.sources).toBe(1)
  })

  test('rejects a request without the bearer token', async () => {
    const response = await fetch(`${base}/hooks/site`, { method: 'POST', body: '{}' })
    expect(response.status).toBe(401)
  })

  test('inherits native previews from the source', async () => {
    const response = await post({ title: 'New post', summary: 'Summary', url: 'https://example.test/post' })
    expect(response.status).toBe(202)
    const item = store.due(new Date(Date.now() + 60_000).toISOString(), 10)[0]
    expect(item?.native).toBe(true)
    expect(item?.channelKey).toBe('news')
  })

  test('lets a request turn native previews off', async () => {
    await post({ title: 'New post', summary: 'Summary', url: 'https://example.test/post', native: false })
    const item = store.due(new Date(Date.now() + 60_000).toISOString(), 10)[0]
    expect(item?.native).toBe(false)
  })

  test('rejects a non-boolean native flag', async () => {
    const response = await post({ title: 'New post', summary: 'Summary', native: 'yes' })
    expect(response.status).toBe(400)
  })

  test('deduplicates on the idempotency key', async () => {
    const body = { title: 'New post', summary: 'Summary', url: 'https://example.test/post' }
    const first = await post(body, { 'idempotency-key': 'post-1' })
    const second = await post(body, { 'idempotency-key': 'post-1' })
    expect(first.status).toBe(202)
    expect(second.status).toBe(200)
    expect(store.counts().pending).toBe(1)
  })
})
