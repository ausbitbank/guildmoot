import { beforeEach, describe, expect, test } from 'bun:test'
import { Queue, retryAt, scheduleDueAt } from '../src/queue'
import { Store } from '../src/store'
import type { Announcement } from '../src/types'

let store: Store
let queue: Queue

const item = (id: string): Announcement => ({
  source: 'test',
  externalId: id,
  title: `Title ${id}`,
  summary: 'Summary',
  channelKey: 'announcements',
})

beforeEach(() => {
  store = Store.open(':memory:')
  queue = new Queue(store, 600, 3)
})

describe('queue', () => {
  test('schedules with a minimum gap', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    expect(scheduleDueAt(now, undefined, 600_000)).toBe('2026-12-09T10:00:00.000Z')
    expect(scheduleDueAt(now, '2026-12-09T10:00:00.000Z', 600_000)).toBe('2026-12-09T10:10:00.000Z')
    expect(scheduleDueAt(now, '2026-12-09T09:00:00.000Z', 600_000)).toBe('2026-12-09T10:00:00.000Z')
  })

  test('enqueues once and spaces items', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    const first = queue.enqueue(item('one'), now)
    const duplicate = queue.enqueue(item('one'), now)
    const second = queue.enqueue(item('two'), now)
    expect(first.queued).toBe(true)
    expect(duplicate.queued).toBe(false)
    expect(Date.parse(second.dueAt) - Date.parse(first.dueAt)).toBe(600_000)
    expect(queue.counts()).toMatchObject({ pending: 2, sent: 0, dead: 0, expired: 0, discarded: 0 })
  })

  test('spaces items per channel, not across channels', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    const announcements = queue.enqueue({ ...item('ann-one'), channelKey: 'announcements' }, now)
    const devlog = queue.enqueue({ ...item('dev-one'), channelKey: 'devlog' }, now)
    expect(devlog.dueAt).toBe(announcements.dueAt)
    const second = queue.enqueue({ ...item('ann-two'), channelKey: 'announcements' }, now)
    expect(Date.parse(second.dueAt) - Date.parse(announcements.dueAt)).toBe(600_000)
  })

  test('a channel gap follows its own deliveries, not another channel', () => {
    const at = new Date()
    queue.enqueue({ ...item('ann'), channelKey: 'announcements' }, at)
    const [queued] = queue.drain(5, new Date(at.getTime() + 1000))
    queue.markSent(queued!)
    const later = new Date(at.getTime() + 2000)
    expect(queue.enqueue({ ...item('dev'), channelKey: 'devlog' }, later).dueAt).toBe(later.toISOString())
    const sentAt = store.lastSentAt('announcements')!
    expect(Date.parse(queue.enqueue({ ...item('ann-2'), channelKey: 'announcements' }, later).dueAt)).toBe(
      Date.parse(sentAt) + 600_000,
    )
  })

  test('drains due items only', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    queue.enqueue(item('one'), now)
    expect(queue.drain(5, new Date('2026-12-09T09:59:00Z'))).toHaveLength(0)
    expect(queue.drain(5, new Date('2026-12-09T10:00:01Z'))).toHaveLength(1)
  })

  test('baselines existing items without delivering them', () => {
    store.markBaseline([item('old')])
    expect(queue.drain(5, new Date('2026-12-09T10:00:00Z'))).toHaveLength(0)
    expect(queue.enqueue(item('old'))).toMatchObject({ queued: false })
    expect(store.recentSent('2026-12-09T00:00:00Z')).toHaveLength(0)
    expect(queue.counts()).toMatchObject({ pending: 0, sent: 0, dead: 0, expired: 0, discarded: 0 })
    expect(store.lastSentAt()).toBeUndefined()
  })

  test('clears a baseline so it can be backfilled', () => {
    store.markBaseline([item('old')])
    expect(store.clearBaseline('test')).toBe(1)
    expect(queue.enqueue(item('old'))).toMatchObject({ queued: true })
    expect(queue.drain(5, new Date(Date.now() + 60_000))).toHaveLength(1)
  })

  test('marks sent items and records last delivery time', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    queue.enqueue(item('one'), now)
    const [queued] = queue.drain(5, new Date('2026-12-09T10:00:01Z'))
    queue.markSent(queued!)
    expect(queue.counts()).toMatchObject({ pending: 0, sent: 1, dead: 0, expired: 0, discarded: 0 })
    expect(store.lastSentAt()).toBeTruthy()
  })

  test('retries with backoff then dies', () => {
    expect(retryAt(1, new Date('2026-12-09T10:00:00Z'))).toBe('2026-12-09T10:01:00.000Z')
    expect(retryAt(2, new Date('2026-12-09T10:00:00Z'))).toBe('2026-12-09T10:05:00.000Z')

    queue.enqueue(item('one'), new Date('2026-12-09T10:00:00Z'))
    const [queued] = queue.drain(5, new Date('2026-12-09T10:00:01Z'))
    expect(queue.markFailed(queued!, 'boom', new Date('2026-12-09T10:00:01Z'))).toBe('retry')
    expect(queue.counts().pending).toBe(1)

    const [retry] = queue.drain(5, new Date('2026-12-09T10:10:00Z'))
    expect(queue.markFailed(retry!, 'boom', new Date('2026-12-09T10:10:00Z'))).toBe('retry')
    const [last] = queue.drain(5, new Date('2026-12-09T11:00:00Z'))
    expect(queue.markFailed(last!, 'boom', new Date('2026-12-09T11:00:00Z'))).toBe('dead')
    expect(queue.counts()).toMatchObject({ pending: 0, sent: 0, dead: 1, expired: 0, discarded: 0 })
  })

  test('expires items past their TTL before selection', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    const first = queue.enqueue(item('ttl'), now, { ttlSeconds: 10 })
    expect(first.expiresAt).toBe('2026-12-09T10:00:10.000Z')
    expect(queue.counts(new Date(now.getTime() + 9_000))).toMatchObject({ pending: 1, expired: 0 })

    const later = new Date(now.getTime() + 11_000)
    expect(queue.drain(5, later)).toHaveLength(0)
    expect(queue.flush(5, later)).toHaveLength(0)
    expect(queue.counts(later)).toMatchObject({ pending: 0, expired: 1, dead: 0, discarded: 0 })
  })

  test('keeps TTL off by default', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    const result = queue.enqueue(item('forever'), now)
    expect(result.expiresAt).toBeUndefined()
    expect(queue.counts(new Date(now.getTime() + 86_400_000))).toMatchObject({ pending: 1, expired: 0 })
  })

  test('lists, retries, and discards dead rows without losing dedupe', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    queue.enqueue(item('one'), now)
    queue.enqueue(item('two'), now)
    const drained = queue.drain(5, new Date(now.getTime() + 600_000))
    expect(drained).toHaveLength(2)
    for (const entry of drained) queue.markDead(entry, 'boom')

    const dead = store.listDead({ source: 'test', limit: 1 })
    expect(dead).toHaveLength(1)
    expect(dead[0]).toMatchObject({ externalId: 'one', lastError: 'boom', attempts: 1 })
    expect(dead[0]?.deadAt).toBeTruthy()
    expect(store.listDead({ source: 'other' })).toEqual([])

    expect(store.retryDead({ ids: [dead[0]!.id], now })).toBe(1)
    expect(store.listDead()).toHaveLength(1)
    expect(queue.counts(now)).toMatchObject({ pending: 1, dead: 1 })
    const [retried] = queue.drain(5, now)
    expect(retried?.externalId).toBe('one')
    expect(retried?.attempts).toBe(0)
    queue.markSent(retried!)

    const remaining = store.listDead()[0]!
    expect(remaining.externalId).toBe('two')
    expect(store.discardDead([remaining.id], now)).toBe(1)
    expect(store.listDead()).toEqual([])
    expect(queue.counts(now)).toMatchObject({ dead: 0, discarded: 1, pending: 0, sent: 1 })
    expect(store.retryDead({ ids: [remaining.id], now })).toBe(0)
    expect(store.retryDead({ ids: [remaining.id], force: true, now })).toBe(1)
    expect(queue.enqueue(item('two'), now).queued).toBe(false)
  })
})
