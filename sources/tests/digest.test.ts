import { beforeEach, describe, expect, test } from 'bun:test'
import { buildDigest, DigestService } from '../src/digest'
import { Queue } from '../src/queue'
import { Store } from '../src/store'
import type { DigestConfig } from '../src/types'

let store: Store
let queue: Queue

beforeEach(() => {
  store = new Store(':memory:')
  queue = new Queue(store, 0, 3)
})

function seed(id: string, title: string, at: Date) {
  queue.enqueue(
    {
      source: 'rss',
      externalId: id,
      title,
      summary: `${title} summary`,
      url: `https://example.com/${id}`,
      channelKey: 'announcements',
    },
    at,
  )
  const [item] = queue.drain(10, new Date(at.getTime() + 1))
  if (item) queue.markSent(item)
}

describe('digest', () => {
  test('builds a linked bullet summary', () => {
    const text = buildDigest([
      { title: 'First', summary: 'First summary', url: 'https://example.com/1' },
      { title: 'Second', summary: 'Second summary' },
      { title: 'First', summary: 'Duplicate', url: 'https://example.com/1' },
    ])
    expect(text).toContain('[First](https://example.com/1) — First summary')
    expect(text).toContain('Second — Second summary')
    expect(text.match(/\[First\]/g)).toHaveLength(1)
  })

  test('returns an empty string for no items', () => {
    expect(buildDigest([])).toBe('')
  })

  test('queues one digest for the window and respects the interval', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    seed('one', 'First post', new Date('2026-12-08T10:00:00Z'))
    seed('two', 'Second post', new Date('2026-12-09T09:00:00Z'))

    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      maxItems: 8,
    }
    const digests = new DigestService([config], store, queue, { info: () => {}, warn: () => {} })
    expect(digests.runDue(now)).toBe(1)
    expect(digests.runDue(new Date(now.getTime() + 60_000))).toBe(0)

    const [item] = queue.drain(10, new Date(now.getTime() + 120_000))
    expect(item?.source).toBe('digest')
    expect(item?.title).toBe('Weekly update')
    expect(item?.summary).toContain('First post')
    expect(item?.summary).toContain('Second post')
  })

  test('filters by source and records an empty window', () => {
    seed('one', 'First post', new Date('2026-12-09T09:00:00Z'))
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      sources: ['github'],
    }
    const digests = new DigestService([config], store, queue, { info: () => {}, warn: () => {} })
    expect(digests.runDue(new Date('2026-12-09T10:00:00Z'))).toBe(0)
    expect(store.get('digest.weekly.lastAt')).toBeTruthy()
  })
})
