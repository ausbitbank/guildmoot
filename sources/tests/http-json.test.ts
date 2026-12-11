import { describe, expect, test } from 'bun:test'
import { getJson, USER_AGENT } from '../src/http-json'

function fakeFetch(response: Response, seen?: RequestInit) {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    if (seen && init) Object.assign(seen, init)
    return response
  }) as typeof fetch
}

describe('getJson', () => {
  test('sends the shared user agent and bearer token', async () => {
    const seen: RequestInit = {}
    const body = await getJson<{ ok: boolean }>(
      'https://api.example.com/x',
      'secret',
      fakeFetch(Response.json({ ok: true }), seen),
    )
    expect(body.ok).toBe(true)
    expect(seen.headers).toMatchObject({ 'user-agent': USER_AGENT, authorization: 'Bearer secret' })
  })

  test('omits authorization when no token is given', async () => {
    const seen: RequestInit = {}
    await getJson('https://api.example.com/x', undefined, fakeFetch(Response.json({}), seen))
    expect((seen.headers as Record<string, string>).authorization).toBeUndefined()
  })

  test('throws with the URL and status on failure', async () => {
    await expect(
      getJson('https://api.example.com/x', undefined, fakeFetch(new Response('no', { status: 500 }))),
    ).rejects.toThrow('https://api.example.com/x: HTTP 500')
  })
})
