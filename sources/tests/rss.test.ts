import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fetchRss, parseRss } from '../src/adapters/rss'
import type { RssSource } from '../src/types'

const rss = readFileSync(join(import.meta.dir, 'fixtures', 'rss.xml'), 'utf8')
const atom = readFileSync(join(import.meta.dir, 'fixtures', 'atom.xml'), 'utf8')
const youtube = readFileSync(join(import.meta.dir, 'fixtures', 'youtube.xml'), 'utf8')
const sections = readFileSync(join(import.meta.dir, 'fixtures', 'rss-sections.xml'), 'utf8')

const source: RssSource = {
  id: 'blog',
  type: 'rss',
  url: 'https://example.com/feed.xml',
  channelKey: 'announcements',
  kind: 'announcement',
  thread: true,
  limit: 10,
}

describe('RSS adapter', () => {
  test('parses RSS items, links, summaries, images, and dates', () => {
    const items = parseRss(rss, source, 'https://example.com/feed.xml')
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      source: 'blog',
      externalId: 'post-1',
      title: 'First post',
      url: 'https://example.com/posts/first',
      image: 'https://example.com/card.png',
      channelKey: 'announcements',
      thread: true,
    })
    expect(items[0]?.summary).toBe('Hello world & friends.')
    expect(items[0]?.publishedAt).toBe('2026-12-09T10:00:00.000Z')
    expect(items[1]?.url).toBe('https://example.com/posts/second')
  })

  test('applies include and exclude filters', () => {
    const included = parseRss(rss, { ...source, include: 'second' }, 'https://example.com/feed.xml')
    expect(included.map((item) => item.externalId)).toEqual(['post-2'])
    const excluded = parseRss(rss, { ...source, exclude: 'sponsored' }, 'https://example.com/feed.xml')
    expect(excluded.map((item) => item.externalId)).toEqual(['post-1', 'post-2'])
  })

  test('filters on the item category', () => {
    const items = parseRss(sections, source, 'https://example.com/en/rss.xml')
    const devblog = parseRss(sections, { ...source, include: 'Dev Blog' }, 'https://example.com/en/rss.xml')
    expect(devblog.map((item) => item.externalId)).toEqual(['https://example.com/en/devblog/release-notes/'])
    expect(items).toHaveLength(2)
  })

  test('filters on the absolute item url, which works for any language', () => {
    const devblog = parseRss(sections, { ...source, include: '/devblog/' }, 'https://example.com/en/rss.xml')
    const history = parseRss(sections, { ...source, exclude: '/devblog/' }, 'https://example.com/en/rss.xml')
    expect(devblog.map((item) => item.externalId)).toEqual(['https://example.com/en/devblog/release-notes/'])
    expect(history.map((item) => item.externalId)).toEqual(['https://example.com/en/history/harbour/'])
  })

  test('parses Atom entries', () => {
    const items = parseRss(atom, source, 'https://example.com/atom.xml')
    expect(items).toHaveLength(1)
    expect(items[0]?.externalId).toBe('tag:example.com,2026:1')
    expect(items[0]?.url).toBe('https://example.com/atom/1')
    expect(items[0]?.summary).toBe('An atom summary.')
  })

  test('parses nested YouTube media groups and thumbnails', () => {
    const items = parseRss(youtube, source, 'https://www.youtube.com/feeds/videos.xml?channel_id=UCexample')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      externalId: 'yt:video:abc123',
      title: 'Building a Roman harbour',
      url: 'https://www.youtube.com/watch?v=abc123',
      image: 'https://i2.ytimg.com/vi/abc123/hqdefault.jpg',
      summary: 'Watch a harbour grow from a fishing village into a busy port.',
    })
  })

  test('passes through native link-preview mode', () => {
    const items = parseRss(
      youtube,
      { ...source, native: true },
      'https://www.youtube.com/feeds/videos.xml?channel_id=UCexample',
    )
    expect(items[0]?.native).toBe(true)
  })

  test('does not echo the title as the summary', () => {
    const feed = youtube.replace(
      '<media:description>Watch a harbour grow from a fishing village into a busy port.</media:description>',
      '<media:description>Building a Roman harbour</media:description>',
    )
    const items = parseRss(feed, source, 'https://www.youtube.com/feeds/videos.xml?channel_id=UCexample')
    expect(items[0]?.summary).toBe('')
  })

  test('fetchRss rejects a non-OK response', async () => {
    const failing = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch
    await expect(fetchRss(source, failing)).rejects.toThrow('HTTP 500')
  })
})
