import { describe, expect, test } from 'bun:test'
import { classifyHivePost, hivePostUrl, mapHivePost } from '../src/adapters/hive'
import type { HiveSource } from '../src/types'

const source: HiveSource = {
  id: 'hive',
  type: 'hive',
  account: 'example-io',
  channelKey: 'devlog',
}

const post = (tags: string[], extra: Record<string, unknown> = {}) => ({
  author: 'example-io',
  permlink: 'a-post',
  title: 'A post',
  body: 'Body text',
  created: '2026-01-01T00:00:00Z',
  json_metadata: JSON.stringify({ tags }),
  ...extra,
})

describe('Hive classification', () => {
  test('classifies devlog, tour and release tags', () => {
    expect(classifyHivePost(post(['devlog-9']))).toBe('devlog')
    expect(classifyHivePost(post(['feature-tour']))).toBe('tour')
    expect(classifyHivePost(post(['launch-note']))).toBe('release')
    expect(classifyHivePost(post(['hive', 'buildinpublic']))).toBe('post')
  })

  test('falls back to the title for feature tours', () => {
    expect(classifyHivePost(post(['hive'], { title: 'Feature tour: bakery' }))).toBe('tour')
  })

  test('defaults links to banksia.io and accepts an override', () => {
    expect(hivePostUrl('a', 'b')).toBe('https://banksia.io/@a/b')
    expect(hivePostUrl('a', 'b', 'https://example.com/')).toBe('https://example.com/@a/b')
  })
})

describe('Hive mapping', () => {
  test('maps a devlog post with metadata', () => {
    const item = mapHivePost(
      source,
      post(['devlog-9'], {
        title: 'Devlog 9',
        json_metadata: JSON.stringify({
          tags: ['devlog-9'],
          image: ['https://cdn.test/a.png'],
          description: 'What shipped',
        }),
      }),
    )
    expect(item?.title).toBe('Devlog 9')
    expect(item?.summary).toBe('What shipped')
    expect(item?.image).toBe('https://cdn.test/a.png')
    expect(item?.url).toBe('https://banksia.io/@example-io/a-post')
    expect(item?.externalId).toBe('hive:example-io/a-post')
    expect(item?.kind).toBe('announcement')
  })

  test('drops unrelated posts and comments', () => {
    expect(mapHivePost(source, post(['random']))).toBeNull()
    expect(mapHivePost(source, post(['devlog-9'], { depth: 1 }))).toBeNull()
  })

  test('includes untagged posts when the source opts in', () => {
    const everything: HiveSource = { ...source, types: ['post'] }
    expect(mapHivePost(everything, post(['random']))?.title).toBe('A post')
  })

  test('honours the per-source type filter', () => {
    const toursOnly: HiveSource = { ...source, types: ['tour'] }
    expect(mapHivePost(toursOnly, post(['devlog-9']))).toBeNull()
    expect(mapHivePost(toursOnly, post(['tour-1']))?.kind).toBe('announcement')
  })

  test('maps releases to the release kind', () => {
    expect(mapHivePost(source, post(['launch-1']))?.kind).toBe('release')
  })
})
