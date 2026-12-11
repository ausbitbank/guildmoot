import { describe, expect, test } from 'bun:test'
import { parseSourcesHealth, SourcesClient } from '../src/sources-client'

describe('sources health parsing', () => {
  test('reads queue counts and timestamps', () => {
    const health = parseSourcesHealth({
      ok: true,
      sources: 3,
      digests: 1,
      queue: { pending: 2, sent: 40, dead: 1 },
      lastPollAt: '2026-01-01T00:00:00Z',
    })
    expect(health.ok).toBe(true)
    expect(health.queue).toEqual({ pending: 2, sent: 40, dead: 1 })
    expect(health.lastPollAt).toBe('2026-01-01T00:00:00Z')
  })

  test('tolerates a malformed body', () => {
    expect(parseSourcesHealth('nope')).toEqual({ ok: false, error: 'invalid health response' })
    expect(parseSourcesHealth({})).toMatchObject({ ok: false })
  })
})

describe('SourcesClient', () => {
  test('calls the control endpoint with a bearer token', async () => {
    const calls: { url: string; method?: string; auth?: string }[] = []
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        method: init?.method,
        auth: (init?.headers as Record<string, string> | undefined)?.authorization,
      })
      return new Response(JSON.stringify({ ok: true, summary: 'queued 2' }), { status: 200 })
    }) as unknown as typeof fetch
    const client = new SourcesClient({ baseUrl: 'http://127.0.0.1:8791', token: 'admin', fetchImpl })
    const result = await client.digest({ id: 'weekly', preview: true })
    expect(result.ok).toBe(true)
    expect(calls[0]?.url).toBe('http://127.0.0.1:8791/digest')
    expect(calls[0]?.method).toBe('POST')
    expect(calls[0]?.auth).toBe('Bearer admin')
  })

  test('reports an unreachable bridge without throwing', async () => {
    const fetchImpl = (async () => {
      throw new Error('connect ECONNREFUSED')
    }) as unknown as typeof fetch
    const client = new SourcesClient({ baseUrl: 'http://127.0.0.1:8791', fetchImpl })
    const result = await client.health()
    expect(result.ok).toBe(false)
    expect(result.error).toContain('ECONNREFUSED')
  })
})
