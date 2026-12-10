import { describe, expect, test } from 'bun:test'
import { isFailedRun, mapFailedRun } from '../src/adapters/github-ci'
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
})
