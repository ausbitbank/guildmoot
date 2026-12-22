import { beforeEach, describe, expect, test } from 'bun:test'
import { buildDigest, buildMergedDigestMarkdown, groupPullRequests, DigestService } from '../src/digest'
import { Queue } from '../src/queue'
import { Store } from '../src/store'
import type { DigestConfig } from '../src/types'

const realFetch = globalThis.fetch

let store: Store
let queue: Queue

beforeEach(() => {
  store = Store.open(':memory:')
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

  test('queues one digest for the window and respects the interval', async () => {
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
    expect(await digests.runDue(now)).toBe(1)
    expect(await digests.runDue(new Date(now.getTime() + 60_000))).toBe(0)

    const [item] = queue.drain(10, new Date(now.getTime() + 120_000))
    expect(item?.source).toBe('digest')
    expect(item?.title).toBe('Weekly update')
    expect(item?.summary).toContain('First post')
    expect(item?.summary).toContain('Second post')
  })

  test('filters by source and records an empty window', async () => {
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
    expect(await digests.runDue(new Date('2026-12-09T10:00:00Z'))).toBe(0)
    expect(store.get('digest.weekly.lastAt')).toBeTruthy()
  })

  test('does not post a digest whose only content is the pulse', async () => {
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      includeCommunityPulse: true,
    }
    const digests = new DigestService([config], store, queue, { info: () => {}, warn: () => {} })
    digests.render = async () => ({ summary: '**Community pulse**\nJoins 0', count: 0, since: new Date() })
    expect(await digests.runDue(new Date('2026-12-09T10:00:00Z'))).toBe(0)
    expect(queue.drain(10, new Date('2026-12-09T10:00:01Z'))).toHaveLength(0)
    expect(store.get('digest.weekly.lastAt')).toBeTruthy()
  })
})

describe('merged-PR digest', () => {
  const pr = (number: number, labels: string[], author = 'ada') => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    author,
    labels,
  })

  test('groups by the first matching label, not every label', () => {
    const grouped = groupPullRequests([pr(1, ['feature', 'bug']), pr(2, ['bug']), pr(3, ['docs'])])
    const byName = Object.fromEntries(grouped.map((bucket) => [bucket.section.name, bucket.total]))
    expect(byName.Features).toBe(1)
    expect(byName.Fixes).toBe(1)
    expect(byName.Docs).toBe(1)
  })

  test('puts unmatched PRs in Other and caps each section', () => {
    const unmatched = groupPullRequests([pr(1, ['mystery'])])
    expect(unmatched.at(-1)?.section.name).toBe('Other')
    const capped = groupPullRequests(
      [pr(1, ['feature']), pr(2, ['feature']), pr(3, ['feature'])],
      [{ name: 'Features', labels: ['feature'] }],
      2,
    )
    expect(capped[0]?.items).toHaveLength(2)
    expect(capped[0]?.total).toBe(3)
  })

  test('renders contributors and a pulse', () => {
    const markdown = buildMergedDigestMarkdown({
      prs: [pr(1, ['feature'], 'ada'), pr(2, ['bug'], 'bob')],
      pulse: {
        windowDays: 7,
        joins: 4,
        helpPosts: 6,
        helpSolved: 5,
        suggestions: 2,
        suggestionStatuses: { shipped: 1 },
        warnings: 0,
        openReports: 1,
      },
    })
    expect(markdown).toContain('[#1]')
    expect(markdown).toContain('Thanks to @ada, @bob')
    expect(markdown).toContain('Community pulse')
    expect(markdown).toContain('Help 5/6 solved')
  })
})

describe('cron scheduling', () => {
  test('fires on the matching minute only once', async () => {
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      cron: '0 9 * * 1',
      timezone: 'UTC',
    }
    seed('one', 'Monday post', new Date('2026-01-05T08:00:00Z'))
    const digests = new DigestService([config], store, queue, { info: () => {}, warn: () => {} })
    const monday = new Date('2026-01-05T09:00:00Z')
    expect(await digests.runDue(monday)).toBe(1)
    expect(await digests.runDue(new Date(monday.getTime() + 30_000))).toBe(0)
    expect(store.get('digest.weekly.lastAt')).toBeTruthy()
  })

  test('does not fire outside the cron minute', async () => {
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      cron: '0 9 * * 1',
      timezone: 'UTC',
      catchUpMinutes: 0,
    }
    seed('one', 'Monday post', new Date('2026-01-05T08:00:00Z'))
    const digests = new DigestService([config], store, queue, { info: () => {}, warn: () => {} })
    expect(await digests.runDue(new Date('2026-01-05T09:01:00Z'))).toBe(0)
  })

  test('runs the latest missed cron slot once and dedupes across restart', async () => {
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      cron: '0 9 * * 1',
      timezone: 'UTC',
      catchUpMinutes: 60,
    }
    seed('one', 'Monday post', new Date('2026-01-05T08:00:00Z'))
    const log = { info: () => {}, warn: () => {} }
    const first = new DigestService([config], store, queue, log)
    expect(await first.runDue(new Date('2026-01-05T09:40:00Z'))).toBe(1)
    expect(store.get('digest.weekly.lastSlot')).toBe('cron:weekly:UTC:2026-01-05T09:00')
    expect(store.get('digest.weekly.lastSlotAt')).toBe('2026-01-05T09:00:00.000Z')
    expect(await first.runDue(new Date('2026-01-05T09:41:00Z'))).toBe(0)

    const restarted = new DigestService([config], store, queue, log)
    expect(await restarted.runDue(new Date('2026-01-05T09:42:00Z'))).toBe(0)
    expect(queue.counts().pending).toBe(1)
    expect(restarted.status().weekly).toMatchObject({
      catchUpMinutes: 60,
      lastSlot: 'cron:weekly:UTC:2026-01-05T09:00',
      consecutiveFailures: 0,
    })
  })

  test('does not catch up a slot older than catchUpMinutes', async () => {
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      cron: '0 9 * * 1',
      timezone: 'UTC',
      catchUpMinutes: 60,
    }
    seed('one', 'Monday post', new Date('2026-01-05T08:00:00Z'))
    const digests = new DigestService([config], store, queue, { info: () => {}, warn: () => {} })
    expect(await digests.runDue(new Date('2026-01-05T10:05:00Z'))).toBe(0)
    expect(queue.counts().pending).toBe(0)
  })

  test('does not fire twice for the repeated DST fall-back wall time', async () => {
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      cron: '30 1 * * 0',
      timezone: 'America/New_York',
      catchUpMinutes: 60,
    }
    seed('one', 'Fall-back post', new Date('2026-11-01T04:00:00Z'))
    const digests = new DigestService([config], store, queue, { info: () => {}, warn: () => {} })
    expect(await digests.runDue(new Date('2026-11-01T05:30:00Z'))).toBe(1)
    expect(await digests.runDue(new Date('2026-11-01T06:30:00Z'))).toBe(0)
    expect(store.get('digest.weekly.lastSlot')).toBe('cron:weekly:America/New_York:2026-11-01T01:30')
    expect(queue.counts().pending).toBe(1)
  })

  test('records durable failure state, alerts by scope, and clears on recovery', async () => {
    const config: DigestConfig = {
      id: 'weekly',
      title: 'Weekly update',
      channelKey: 'announcements',
      intervalHours: 168,
      windowHours: 168,
      cron: '0 9 * * 1',
      timezone: 'UTC',
      catchUpMinutes: 60,
      mode: 'merged-pulls',
      repo: 'owner/repo',
    }
    const alerts = { channelKey: 'ops-alerts', afterFailures: 2, cooldownSeconds: 3600 }
    const failing = new DigestService(
      [config],
      store,
      queue,
      { info: () => {}, warn: () => {} },
      {
        alerts,
        fetchImpl: Object.assign(async () => new Response('nope', { status: 500 }), {
          preconnect: realFetch.preconnect,
        }),
      },
    )
    expect(await failing.runDue(new Date('2026-01-05T09:00:00Z'))).toBe(0)
    expect(failing.status().weekly).toMatchObject({
      consecutiveFailures: 1,
      lastError: 'GitHub search: HTTP 500',
    })
    expect(store.get('alerts.failures.digest')).toBe('1')
    expect(queue.counts().pending).toBe(0)

    expect(await failing.runDue(new Date('2026-01-05T09:01:00Z'))).toBe(0)
    expect(failing.status().weekly?.consecutiveFailures).toBe(2)
    expect(failing.status().weekly?.lastAttemptAt).toBe('2026-01-05T09:01:00.000Z')
    const [alert] = queue.drain(10, new Date('2026-01-05T09:02:00Z'))
    expect(alert).toMatchObject({ source: 'ops', channelKey: 'ops-alerts' })
    expect(alert?.summary).toContain('2 consecutive digest failure(s)')

    const recovering = new DigestService(
      [config],
      store,
      queue,
      { info: () => {}, warn: () => {} },
      {
        alerts,
        fetchImpl: Object.assign(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }), {
          preconnect: realFetch.preconnect,
        }),
      },
    )
    expect(await recovering.runDue(new Date('2026-01-05T09:02:00Z'))).toBe(0)
    expect(recovering.status().weekly).toMatchObject({ consecutiveFailures: 0 })
    expect(recovering.status().weekly?.lastError).toBeUndefined()
    expect(recovering.status().weekly?.lastSuccessAt).toBe('2026-01-05T09:02:00.000Z')
    expect(store.get('alerts.failures.digest')).toBe('0')
  })
})
