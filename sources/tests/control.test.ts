import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { startHttp } from '../src/http'
import { Logger } from '../src/logger'
import { Queue } from '../src/queue'
import { Store } from '../src/store'
import type { Announcement, GithubSource, SourcesConfig } from '../src/types'
import { mapRelease } from '../src/adapters/github'

const ADMIN = 'admin-secret'
const SITE_TOKEN = 'site-token'
const GH_SECRET = 'gh-secret'

function config(): SourcesConfig {
  return {
    schemaVersion: 1,
    bot: { url: 'http://127.0.0.1:1', token: 'unused', defaultChannelKey: 'announcements' },
    http: { enabled: true, host: '127.0.0.1', port: 0 },
    databasePath: ':memory:',
    pollSeconds: 300,
    drainSeconds: 30,
    minGapSeconds: 0,
    maxPerRun: 5,
    maxAttempts: 3,
    baselineOnFirstRun: false,
    adminToken: ADMIN,
    sources: [
      {
        id: 'site',
        type: 'webhook',
        path: '/hooks/site',
        tokenEnv: 'SITE_WEBHOOK_TOKEN',
        channelKey: 'news',
        kind: 'announcement',
        ttlSeconds: 30,
      },
      {
        id: 'gh',
        type: 'github-webhook',
        path: '/hooks/gh',
        secretEnv: 'GH_WEBHOOK_SECRET',
        repo: 'owner/repo',
        channelKey: 'github',
        ignoredActors: ['Renovate'],
        dedupeGroup: 'gh',
      },
    ],
    digests: [
      {
        id: 'weekly',
        title: 'Weekly',
        channelKey: 'announcements',
        intervalHours: 168,
        windowHours: 168,
      },
    ],
    alerts: { channelKey: 'devchat' },
  }
}

let store: Store
let queue: Queue
let server: ReturnType<typeof startHttp>
let base: string

beforeEach(() => {
  process.env.SITE_WEBHOOK_TOKEN = SITE_TOKEN
  process.env.GH_WEBHOOK_SECRET = GH_SECRET
  store = Store.open(':memory:')
  queue = new Queue(store, 0, 3)
  server = startHttp({
    config: config(),
    store,
    queue,
    log: new Logger('error'),
    startedAt: Date.now(),
  })
  base = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  store.close()
  delete process.env.SITE_WEBHOOK_TOKEN
  delete process.env.GH_WEBHOOK_SECRET
})

function admin(path: string, body?: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function postSite(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}/hooks/site`, {
    method: 'POST',
    headers: { authorization: `Bearer ${SITE_TOKEN}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function postGithub(event: string, delivery: string, payload: unknown): Promise<Response> {
  const raw = JSON.stringify(payload)
  const signature = `sha256=${createHmac('sha256', GH_SECRET).update(raw, 'utf8').digest('hex')}`
  return fetch(`${base}/hooks/gh`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': delivery,
      'x-hub-signature-256': signature,
    },
    body: raw,
  })
}

const siteItem = (id: string, overrides: Partial<Announcement> = {}): Announcement => ({
  source: 'site',
  externalId: id,
  title: `Title ${id}`,
  summary: 'Summary',
  channelKey: 'news',
  ...overrides,
})

describe('control API', () => {
  test('requires the admin token and the right methods', async () => {
    expect((await fetch(`${base}/queue/dead`)).status).toBe(401)
    expect((await fetch(`${base}/queue/retry`, { method: 'POST', body: '{}' })).status).toBe(401)
    const wrong = await fetch(`${base}/queue/dead`, { headers: { authorization: 'Bearer nope' } })
    expect(wrong.status).toBe(401)
    expect((await admin('/queue/retry')).status).toBe(405)
    expect((await admin('/queue/dead', {})).status).toBe(405)
  })

  test('exposes source health and queue/admin counters in /health', async () => {
    store.set('poll.lastStatus.site', 'ok')
    store.set('poll.durationMs.site', '42')
    store.set('poll.error.site', 'none')
    store.set('poll.lastAttempt.site', '2026-12-09T10:00:00.000Z')
    store.set('poll.nextDue.site', '2026-12-09T10:05:00.000Z')

    queue.enqueue(siteItem('live'))
    const expired = queue.enqueue(siteItem('expired', { channelKey: 'evergreen' }), new Date(Date.now() - 60_000), {
      ttlSeconds: 5,
    })
    expect(expired.expiresAt).toBeTruthy()
    queue.enqueue(siteItem('dead', { channelKey: 'dead-channel' }))
    const [dead] = queue.drain(10, new Date(Date.now() + 1_000)).filter((item) => item.externalId === 'dead')
    if (dead) {
      queue.markDead(dead, 'nope')
      store.discardDead([dead.id])
    }

    const response = await fetch(`${base}/health`)
    const body = (await response.json()) as {
      queue: { expired: number; discarded: number; dead: number; oldestPendingAgeSeconds: number }
      sourceHealth: Record<string, Record<string, unknown>>
      digestHealth: Record<string, Record<string, unknown>>
    }
    expect(body.queue.expired).toBe(1)
    expect(body.queue.discarded).toBe(1)
    expect(body.queue.dead).toBe(0)
    expect(typeof body.queue.oldestPendingAgeSeconds).toBe('number')
    expect(body.sourceHealth.site).toMatchObject({
      id: 'site',
      type: 'webhook',
      pollSeconds: 300,
      lastStatus: 'ok',
      lastDurationMs: 42,
      lastError: 'none',
      lastAttemptAt: '2026-12-09T10:00:00.000Z',
      nextDueAt: '2026-12-09T10:05:00.000Z',
    })
    expect(body.sourceHealth.gh?.lastStatus).toBe('never')
    expect(body.digestHealth.weekly).toMatchObject({
      id: 'weekly',
      catchUpMinutes: 60,
      consecutiveFailures: 0,
    })
  })

  test('lists, retries, and discards dead webhook items', async () => {
    const body = { title: 'New post', summary: 'Summary', url: 'https://example.test/post' }
    expect((await postSite(body, { 'idempotency-key': 'j1' })).status).toBe(202)
    const [first] = queue.drain(10, new Date(Date.now() + 1_000))
    expect(first?.externalId).toBe('j1')
    queue.markDead(first!, 'delivery down')

    const listed = await admin('/queue/dead?source=site&limit=10')
    expect(listed.status).toBe(200)
    const deadBody = (await listed.json()) as {
      count: number
      items: { id: number; externalId: string; lastError: string }[]
    }
    expect(deadBody.count).toBe(1)
    expect(deadBody.items[0]).toMatchObject({ externalId: 'j1', lastError: 'delivery down' })
    const id = deadBody.items[0]!.id

    expect((await admin('/queue/dead?source=other')).status).toBe(200)
    const other = (await (await admin('/queue/dead?source=other')).json()) as { count: number }
    expect(other.count).toBe(0)
    expect((await admin('/queue/dead?limit=0')).status).toBe(400)

    expect((await admin('/queue/retry', { ids: [] })).status).toBe(400)
    expect((await admin('/queue/retry', { source: '' })).status).toBe(400)
    expect((await admin('/queue/retry', { limit: 201 })).status).toBe(400)
    expect((await admin('/queue/retry', { force: 'yes' })).status).toBe(400)
    const retried = await admin('/queue/retry', { ids: [id] })
    expect(retried.status).toBe(200)
    expect(((await retried.json()) as { retried: number }).retried).toBe(1)

    const [again] = queue.drain(10, new Date(Date.now() + 1_000))
    expect(again?.externalId).toBe('j1')
    expect(again?.attempts).toBe(0)
    queue.markDead(again!, 'still down')
    const discarded = await admin('/queue/discard', { ids: [id] })
    expect(discarded.status).toBe(200)
    expect(((await discarded.json()) as { discarded: number }).discarded).toBe(1)
    expect(((await (await admin('/queue/dead')).json()) as { count: number }).count).toBe(0)

    const health = (await (await fetch(`${base}/health`)).json()) as { queue: { dead: number; discarded: number } }
    expect(health.queue).toMatchObject({ dead: 0, discarded: 1 })

    expect((await postSite(body, { 'idempotency-key': 'j1' })).status).toBe(200)
    expect(((await (await admin('/queue/retry', { ids: [id] })).json()) as { retried: number }).retried).toBe(0)
    expect(
      ((await (await admin('/queue/retry', { ids: [id], force: true })).json()) as { retried: number }).retried,
    ).toBe(1)
    expect((await admin('/queue/discard', { ids: [] })).status).toBe(400)
  })

  test('applies source and payload TTLs to webhook items', async () => {
    const defaultTtl = (await (await postSite({ title: 'A', summary: 'B' })).json()) as { expiresAt: string }
    const defaultMs = Date.parse(defaultTtl.expiresAt) - Date.now()
    expect(defaultMs).toBeGreaterThan(25_000)
    expect(defaultMs).toBeLessThanOrEqual(30_000)

    const shortTtl = (await (await postSite({ title: 'C', summary: 'D', ttlSeconds: 2 })).json()) as {
      expiresAt: string
    }
    const shortMs = Date.parse(shortTtl.expiresAt) - Date.now()
    expect(shortMs).toBeGreaterThan(1_000)
    expect(shortMs).toBeLessThanOrEqual(2_000)

    expect((await postSite({ title: 'E', summary: 'F', ttlSeconds: 0 })).status).toBe(400)
    expect((await postSite({ title: 'E', summary: 'F', ttlSeconds: '5' })).status).toBe(400)
  })

  test('scopes GitHub webhooks to the repository and ignored actors', async () => {
    const push = (repo: string, sender: string) => ({
      repository: { full_name: repo },
      ref: 'refs/heads/main',
      sender: { login: sender },
      commits: [{ id: 'abcdef1', message: 'Hello', url: 'https://github.com/owner/repo/commit/abcdef1' }],
    })
    const mismatch = await postGithub('push', 'd1', push('evil/repo', 'ada'))
    expect(mismatch.status).toBe(204)
    expect(queue.counts().pending).toBe(0)

    const ignored = await postGithub('push', 'd2', push('OWNER/REPO', 'renovate'))
    expect(ignored.status).toBe(204)
    const accepted = await postGithub('push', 'd3', push('owner/repo', 'ada'))
    expect(accepted.status).toBe(202)

    const health = (await (await fetch(`${base}/health`)).json()) as {
      webhooks: Record<string, { ignored: number; repoMismatch: number; deduplicated: number }>
    }
    expect(health.webhooks.gh).toMatchObject({ ignored: 2, repoMismatch: 1, deduplicated: 0 })
  })

  test('deduplicates a webhook object against a polled object in the same group', async () => {
    const github: GithubSource = {
      id: 'repo',
      type: 'github',
      repo: 'owner/repo',
      events: ['release'],
      channelKey: 'github',
    }
    const release = {
      id: 55,
      tag_name: 'v1.0.0',
      name: 'Version 1',
      body: 'Notes',
      html_url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
      published_at: '2026-12-09T10:00:00Z',
      draft: false,
      prerelease: false,
    }
    const polled = mapRelease(github, release)
    expect(polled).toBeTruthy()
    queue.enqueue(polled!, new Date(), { dedupeGroup: 'gh' })

    const payload = {
      action: 'published',
      repository: { full_name: 'owner/repo' },
      sender: { login: 'ada' },
      release: {
        id: 55,
        tag_name: 'v1.0.0',
        name: 'Version 1',
        body: 'Notes',
        html_url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
        published_at: '2026-12-09T10:00:00Z',
        draft: false,
      },
    }
    const duplicate = await postGithub('release', 'webhook-1', payload)
    expect(duplicate.status).toBe(202)
    expect(((await duplicate.json()) as { queued: number }).queued).toBe(0)
    expect(queue.counts().pending).toBe(1)
    const health = (await (await fetch(`${base}/health`)).json()) as {
      webhooks: Record<string, { deduplicated: number }>
    }
    expect(health.webhooks.gh.deduplicated).toBe(1)
  })

  test('returns 409 for pending and stale pending issue requests', async () => {
    const request = { repo: 'owner/repo', title: 'A bug', body: 'It broke.', externalId: 'issue-1' }
    const older = new Date(Date.now() - 360_000)
    const fresh = store.claimIssueRequest({
      repo: 'owner/repo',
      externalId: 'issue-1',
      now: new Date(),
      staleMs: 300_000,
    })
    expect(fresh.outcome).toBe('claimed')
    const pending = await admin('/issue', request)
    expect(pending.status).toBe(409)
    expect(((await pending.json()) as { conflict: string }).conflict).toBe('pending')

    store.finishIssueRequest('owner/repo', 'issue-1', {
      ok: true,
      status: 201,
      number: 7,
      url: 'https://github.com/owner/repo/issues/7',
    })
    const succeeded = await admin('/issue', request)
    expect(succeeded.status).toBe(200)
    expect(((await succeeded.json()) as { reused: boolean; number: number }).reused).toBe(true)

    store.claimIssueRequest({
      repo: 'owner/repo',
      externalId: 'issue-2',
      now: older,
      staleMs: 300_000,
    })
    const stale = await admin('/issue', { ...request, externalId: 'issue-2' })
    expect(stale.status).toBe(409)
    const staleBody = (await stale.json()) as { conflict: string; forceNewRequired: boolean }
    expect(staleBody).toMatchObject({ conflict: 'stale-pending', forceNewRequired: true })
  })
})
