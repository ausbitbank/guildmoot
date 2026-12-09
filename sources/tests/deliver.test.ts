import { describe, expect, test } from 'bun:test'
import { deliver } from '../src/deliver'
import type { QueuedItem } from '../src/types'

const item: QueuedItem = {
  id: 1,
  source: 'rss',
  externalId: 'post-1',
  title: 'Title',
  summary: 'Summary',
  url: 'https://example.com/post',
  channelKey: 'announcements',
  kind: 'announcement',
  attempts: 0,
  dueAt: new Date().toISOString(),
}

const options = { baseUrl: 'http://127.0.0.1:8790', token: 'test-token' }

describe('delivery', () => {
  test('posts the announcement and returns success', async () => {
    let body: Record<string, unknown> | undefined
    const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return Response.json({ ok: true }, { status: 201 })
    }) as unknown as typeof fetch
    const result = await deliver(item, { ...options, fetchImpl: fake })
    expect(result).toEqual({ ok: true, status: 201, retry: false })
    expect(body).toMatchObject({ source: 'rss', externalId: 'post-1', channelKey: 'announcements' })
  })

  test('passes native link-preview mode through', async () => {
    let body: Record<string, unknown> | undefined
    const fake = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return Response.json({ ok: true }, { status: 201 })
    }) as unknown as typeof fetch
    await deliver({ ...item, native: true }, { ...options, fetchImpl: fake })
    expect(body?.native).toBe(true)
  })

  test('retries server errors and rate limits', async () => {
    for (const status of [500, 429]) {
      const fake = (async () => new Response('nope', { status })) as unknown as typeof fetch
      const result = await deliver(item, { ...options, fetchImpl: fake })
      expect(result.ok).toBe(false)
      expect(result.retry).toBe(true)
    }
  })

  test('does not retry a rejected payload', async () => {
    const fake = (async () => new Response('bad', { status: 400 })) as unknown as typeof fetch
    const result = await deliver(item, { ...options, fetchImpl: fake })
    expect(result.ok).toBe(false)
    expect(result.retry).toBe(false)
  })

  test('retries a network failure', async () => {
    const fake = (async () => {
      throw new Error('connection refused')
    }) as unknown as typeof fetch
    const result = await deliver(item, { ...options, fetchImpl: fake })
    expect(result.ok).toBe(false)
    expect(result.retry).toBe(true)
    expect(result.error).toContain('connection refused')
  })
})
