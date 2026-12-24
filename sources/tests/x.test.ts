import { describe, expect, test } from 'bun:test'
import { fetchXProfile, parseXProfile } from '../src/adapters/x'
import type { XSource } from '../src/types'

const source: XSource = {
  id: 'tweets',
  type: 'x',
  screenName: 'examplegame',
  channelKey: 'devlog',
  kind: 'announcement',
  thread: true,
  limit: 10,
}

const payload = {
  code: 200,
  results: [
    {
      type: 'status',
      id: '100',
      url: 'https://x.com/examplegame/status/100',
      text: 'A new build is live.\n\nWishlist the game today.',
      created_at: 'Wed Dec 09 12:00:00 +0000 2026',
      replying_to: null,
      media: { all: [{ type: 'video', thumbnail_url: 'https://pbs.twimg.com/thumb.jpg' }] },
    },
    {
      type: 'status',
      id: '101',
      url: 'https://x.com/examplegame/status/101',
      text: 'A reply',
      replying_to: { screen_name: 'someone' },
    },
    {
      type: 'status',
      id: '102',
      url: 'https://x.com/examplegame/status/102',
      text: '',
      created_timestamp: 1_796_000_000,
      media: { all: [{ type: 'photo', url: 'https://pbs.twimg.com/photo.jpg' }] },
    },
  ],
}

describe('X adapter', () => {
  test('maps posts, uses the first line as a title, and skips replies', () => {
    const items = parseXProfile(payload, source)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      source: 'tweets',
      externalId: 'x:100',
      title: 'A new build is live.',
      summary: 'Wishlist the game today.',
      url: 'https://x.com/examplegame/status/100',
      image: 'https://pbs.twimg.com/thumb.jpg',
      channelKey: 'devlog',
      thread: true,
      publishedAt: '2026-12-09T12:00:00.000Z',
    })
  })

  test('describes media-only posts and falls back to a photo when there is no thumbnail', () => {
    const items = parseXProfile(payload, source)
    expect(items[1]).toMatchObject({
      title: 'New post from @examplegame',
      summary: '',
      image: 'https://pbs.twimg.com/photo.jpg',
      publishedAt: new Date(1_796_000_000_000).toISOString(),
    })
  })

  test('includes replies when asked', () => {
    const items = parseXProfile(payload, { ...source, replies: true })
    expect(items.map((item) => item.externalId)).toEqual(['x:100', 'x:101', 'x:102'])
  })

  test('passes through native link-preview mode', () => {
    const items = parseXProfile(payload, { ...source, native: true })
    expect(items[0]?.native).toBe(true)
  })

  test('drops statuses authored by other accounts in a mixed timeline', () => {
    const mixed = {
      code: 200,
      results: [
        {
          type: 'status',
          id: '200',
          url: 'https://x.com/examplegame/status/200',
          text: 'Mine',
          author: { screen_name: 'examplegame' },
        },
        {
          type: 'status',
          id: '201',
          url: 'https://x.com/other/status/201',
          text: 'Not mine',
          author: { screen_name: 'other' },
        },
      ],
    }
    const items = parseXProfile(mixed, source)
    expect(items.map((item) => item.externalId)).toEqual(['x:200'])
  })

  test('rejects an unexpected response', () => {
    expect(() => parseXProfile({}, source)).toThrow('unexpected response')
  })

  test('fetchXProfile reports API errors', async () => {
    const failing = (async () =>
      new Response(JSON.stringify({ code: 404, message: 'Not found' }), { status: 200 })) as unknown as typeof fetch
    await expect(fetchXProfile(source, failing, 0)).rejects.toThrow('Not found')
  })

  test('retries a transient 404 with the replies query', async () => {
    const urls: string[] = []
    const flaky = (async (input: Parameters<typeof fetch>[0]) => {
      urls.push(String(input))
      if (urls.length === 1) return new Response('nope', { status: 404 })
      return new Response(JSON.stringify(payload), { status: 200 })
    }) as unknown as typeof fetch
    const items = await fetchXProfile(source, flaky, 0)
    expect(urls).toHaveLength(2)
    expect(new URL(urls[0]!).searchParams.get('with_replies')).toBeNull()
    expect(new URL(urls[1]!).searchParams.get('with_replies')).toBe('1')
    expect(items).toHaveLength(2)
  })
})
