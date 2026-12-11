import { describe, expect, test } from 'bun:test'
import { adminPost, flag, hasFlag } from '../src/cli-admin'

describe('cli-admin', () => {
  test('reads --name=value and boolean flags', () => {
    expect(flag(['--id=weekly'], 'id')).toBe('weekly')
    expect(flag([], 'id')).toBeUndefined()
    expect(hasFlag(['--preview'], 'preview')).toBe(true)
    expect(hasFlag(['--preview=false'], 'preview')).toBe(false)
  })

  test('posts JSON and parses a JSON response', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    const result = await adminPost(
      { baseUrl: 'http://127.0.0.1:8791', token: 't' },
      '/sync',
      { source: 'all' },
      fetchImpl,
    )
    expect(result).toEqual({ ok: true, status: 200, data: { ok: true } })
    expect(calls[0]?.url).toBe('http://127.0.0.1:8791/sync')
    expect(calls[0]?.init?.headers).toMatchObject({ authorization: 'Bearer t' })
  })

  test('returns raw text when the response is not JSON', async () => {
    const fetchImpl = (async () => new Response('plain', { status: 400 })) as unknown as typeof fetch
    const result = await adminPost({ baseUrl: 'http://127.0.0.1:8791', token: 't' }, '/x', {}, fetchImpl)
    expect(result).toEqual({ ok: false, status: 400, data: 'plain' })
  })
})
