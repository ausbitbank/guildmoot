import { describe, expect, test } from 'bun:test'
import { allowedRepos, createIssue, createIssueIdempotent, validateIssueRequest } from '../src/issues'
import { Store } from '../src/store'

const valid = { repo: 'owner/repo', title: 'A bug', body: 'It broke.' }

describe('issue validation', () => {
  test('accepts a well-formed request', () => {
    expect(validateIssueRequest(valid)).toBeUndefined()
  })

  test('rejects bad repos, titles and empty bodies', () => {
    expect(validateIssueRequest({ ...valid, repo: 'nope' })).toBeString()
    expect(validateIssueRequest({ ...valid, title: '' })).toBeString()
    expect(validateIssueRequest({ ...valid, body: ' ' })).toBeString()
  })

  test('enforces an allow-list', () => {
    const allow = allowedRepos('owner/repo, other/repo')
    expect(allow?.has('owner/repo')).toBe(true)
    expect(validateIssueRequest({ ...valid, repo: 'evil/repo' }, allow)).toBeString()
  })

  test('ignores invalid entries in the allow-list', () => {
    expect(allowedRepos('not a repo')).toBeUndefined()
    expect(allowedRepos(undefined)).toBeUndefined()
  })
})

describe('createIssue', () => {
  test('posts to the GitHub API and returns the issue URL', async () => {
    const calls: { url: string; body: string }[] = []
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), body: String(init?.body) })
      return new Response(JSON.stringify({ number: 12, html_url: 'https://github.com/owner/repo/issues/12' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const result = await createIssue({ ...valid, labels: ['enhancement'] }, { token: 't', fetchImpl })
    expect(result.ok).toBe(true)
    expect(result.number).toBe(12)
    expect(result.url).toContain('/issues/12')
    expect(calls[0]?.url).toBe('https://api.github.com/repos/owner/repo/issues')
    expect(calls[0]?.body).toContain('enhancement')
  })

  test('explains a missing token', async () => {
    const result = await createIssue(valid, {})
    expect(result.ok).toBe(false)
    expect(result.error).toContain('GITHUB_ISSUE_TOKEN')
  })

  test('surfaces the GitHub error message', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ message: 'Validation Failed' }), { status: 422 })) as unknown as typeof fetch
    const result = await createIssue(valid, { token: 't', fetchImpl })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('422')
    expect(result.error).toContain('Validation Failed')
  })
})

describe('idempotent issue requests', () => {
  test('reuses a succeeded result and conflicts on fresh or stale pending rows', async () => {
    const store = Store.open(':memory:')
    try {
      let calls = 0
      const fetchImpl = (async () => {
        calls += 1
        return new Response(JSON.stringify({ number: 12, html_url: 'https://github.com/owner/repo/issues/12' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }) as unknown as typeof fetch
      const now = new Date('2026-12-09T10:00:00Z')
      const input = { ...valid, externalId: 'req-1' }
      const first = await createIssueIdempotent(input, { store, token: 't', fetchImpl, now })
      expect(first).toMatchObject({ ok: true, reused: false, httpStatus: 201, number: 12 })
      expect(calls).toBe(1)
      const second = await createIssueIdempotent(input, {
        store,
        token: 't',
        fetchImpl,
        now: new Date(now.getTime() + 1_000),
      })
      expect(second).toMatchObject({ ok: true, reused: true, httpStatus: 200, number: 12 })
      expect(calls).toBe(1)

      const pendingInput = { ...valid, externalId: 'req-2' }
      expect(store.claimIssueRequest({ repo: valid.repo, externalId: 'req-2', now, staleMs: 300_000 }).outcome).toBe(
        'claimed',
      )
      const pending = await createIssueIdempotent(pendingInput, {
        store,
        token: 't',
        fetchImpl,
        now: new Date(now.getTime() + 60_000),
        staleMs: 300_000,
      })
      expect(pending).toMatchObject({ ok: false, httpStatus: 409, conflict: 'pending' })
      expect(calls).toBe(1)
      const stale = await createIssueIdempotent(pendingInput, {
        store,
        token: 't',
        fetchImpl,
        now: new Date(now.getTime() + 360_000),
        staleMs: 300_000,
      })
      expect(stale).toMatchObject({
        ok: false,
        httpStatus: 409,
        conflict: 'stale-pending',
        forceNewRequired: true,
      })
      expect(calls).toBe(1)
      const forced = await createIssueIdempotent(pendingInput, {
        store,
        token: 't',
        fetchImpl,
        now: new Date(now.getTime() + 360_000),
        staleMs: 300_000,
        forceNew: true,
      })
      expect(forced).toMatchObject({ ok: true, reused: false, httpStatus: 201 })
      expect(calls).toBe(2)
    } finally {
      store.close()
    }
  })

  test('does not duplicate an in-flight request and retries failed rows', async () => {
    const store = Store.open(':memory:')
    try {
      const gate = Promise.withResolvers<Response>()
      let calls = 0
      const fetchImpl = (async () => {
        calls += 1
        return gate.promise
      }) as unknown as typeof fetch
      const input = { ...valid, externalId: 'req-concurrent' }
      const first = createIssueIdempotent(input, { store, token: 't', fetchImpl })
      const second = await createIssueIdempotent(input, { store, token: 't', fetchImpl })
      expect(second).toMatchObject({ ok: false, httpStatus: 409, conflict: 'pending' })
      expect(calls).toBe(1)
      gate.resolve(
        new Response(JSON.stringify({ number: 21, html_url: 'https://github.com/owner/repo/issues/21' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      )
      expect(await first).toMatchObject({ ok: true, httpStatus: 201, number: 21 })

      let retryCalls = 0
      const retryFetch = (async () => {
        retryCalls += 1
        if (retryCalls === 1) {
          return new Response(JSON.stringify({ message: 'boom' }), { status: 500 })
        }
        return new Response(JSON.stringify({ number: 22, html_url: 'https://github.com/owner/repo/issues/22' }), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }) as unknown as typeof fetch
      const retryInput = { ...valid, externalId: 'req-retry' }
      expect(await createIssueIdempotent(retryInput, { store, token: 't', fetchImpl: retryFetch })).toMatchObject({
        ok: false,
        httpStatus: 400,
      })
      expect(await createIssueIdempotent(retryInput, { store, token: 't', fetchImpl: retryFetch })).toMatchObject({
        ok: true,
        httpStatus: 201,
        number: 22,
      })
      expect(retryCalls).toBe(2)
    } finally {
      store.close()
    }
  })
})
