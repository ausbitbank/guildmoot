import { describe, expect, test } from 'bun:test'
import { fetchGithubCi, isFailedRun, mapFailedRun } from '../src/adapters/github-ci'
import { Store } from '../src/store'
import type { GithubCiSource } from '../src/types'

const source: GithubCiSource = { id: 'ci', type: 'github-ci', repo: 'owner/repo', channelKey: 'devchat' }

const run = (overrides: Record<string, unknown> = {}) => ({
  id: 42,
  name: 'CI',
  head_branch: 'main',
  head_sha: 'abcdef1234567890',
  html_url: 'https://github.com/owner/repo/actions/runs/42',
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:01:00Z',
  ...overrides,
})

describe('CI failure detection', () => {
  test('accepts failed conclusions only when completed', () => {
    expect(isFailedRun(run())).toBe(true)
    expect(isFailedRun(run({ conclusion: 'timed_out' }))).toBe(true)
    expect(isFailedRun(run({ conclusion: 'success' }))).toBe(false)
    expect(isFailedRun(run({ status: 'in_progress', conclusion: null }))).toBe(false)
  })

  test('maps a failed run to an announcement', () => {
    const item = mapFailedRun(source, run())
    expect(item.externalId).toBe('ci:run:42')
    expect(item.title).toContain('CI failed')
    expect(item.title).toContain('main')
    expect(item.summary).toContain('failure')
    expect(item.summary).toContain('abcdef1')
    expect(item.channelKey).toBe('devchat')
  })

  test('emits one recovery notice after a notified failure and then clears state', async () => {
    const store = Store.open(':memory:')
    try {
      const recovering: GithubCiSource = { ...source, notifyRecovery: true }
      let runs: Record<string, unknown>[] = []
      const fetchImpl = (async () =>
        new Response(JSON.stringify({ workflow_runs: runs }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch
      const poll = () => fetchGithubCi(recovering, { token: 't', store, fetchImpl })

      expect(await poll()).toEqual([])
      runs = [run({ id: 42, updated_at: '2026-01-01T00:01:00Z' })]
      expect((await poll()).map((item) => item.externalId)).toEqual(['ci:run:42'])
      expect(store.get('ci.failed.ci.CI.main')).toContain('"runId":42')

      runs = [run({ id: 43, conclusion: 'success', updated_at: '2026-01-01T00:02:00Z' })]
      const recovered = await poll()
      expect(recovered).toHaveLength(1)
      expect(recovered[0]?.externalId).toBe('ci:recover:43')
      expect(recovered[0]?.title).toContain('CI recovered')
      expect(store.get('ci.failed.ci.CI.main')).toBeUndefined()
      expect(await poll()).toEqual([])

      runs = [run({ id: 44, updated_at: '2026-01-01T00:03:00Z' })]
      await poll()
      runs = [
        run({
          id: 45,
          name: 'Lint',
          conclusion: 'success',
          updated_at: '2026-01-01T00:04:00Z',
        }),
      ]
      expect(await poll()).toEqual([])
      expect(store.get('ci.failed.ci.CI.main')).toContain('"runId":44')
      runs = [run({ id: 46, conclusion: 'success', updated_at: '2026-01-01T00:05:00Z' })]
      expect((await poll()).map((item) => item.externalId)).toEqual(['ci:recover:46'])
    } finally {
      store.close()
    }
  })

  test('is opt-in and does not create recovery state during a baseline poll', async () => {
    const store = Store.open(':memory:')
    try {
      let runs: Record<string, unknown>[] = [run({ id: 42, updated_at: '2026-01-01T00:01:00Z' })]
      const fetchImpl = (async () =>
        new Response(JSON.stringify({ workflow_runs: runs }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch
      expect((await fetchGithubCi(source, { token: 't', store, fetchImpl })).map((item) => item.externalId)).toEqual([
        'ci:run:42',
      ])
      expect(store.get('ci.failed.ci.CI.main')).toBeUndefined()

      const recovering: GithubCiSource = { ...source, notifyRecovery: true }
      await fetchGithubCi(recovering, { token: 't', store, fetchImpl, baseline: true })
      expect(store.get('ci.failed.ci.CI.main')).toBeUndefined()
      runs = [run({ id: 43, conclusion: 'success', updated_at: '2026-01-01T00:02:00Z' })]
      expect(await fetchGithubCi(recovering, { token: 't', store, fetchImpl })).toEqual([])
    } finally {
      store.close()
    }
  })
})
