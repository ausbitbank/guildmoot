import { createHmac } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { mapIssue, mapPull, mapRelease } from '../src/adapters/github'
import { mapGithubWebhook, verifySignature } from '../src/webhook-github'
import type { GithubSource, GithubWebhookSource } from '../src/types'

const source: GithubWebhookSource = {
  id: 'gh',
  type: 'github-webhook',
  path: '/webhooks/github',
  secretEnv: 'GITHUB_WEBHOOK_SECRET',
  channelKey: 'github',
}

function sign(body: string, secret = 'shh'): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`
}

describe('webhook signatures', () => {
  test('accepts a matching signature', () => {
    const body = '{"hello":"world"}'
    expect(verifySignature(body, 'shh', sign(body))).toBe(true)
  })

  test('rejects a wrong or missing signature', () => {
    const body = '{"hello":"world"}'
    expect(verifySignature(body, 'shh', sign(body, 'other'))).toBe(false)
    expect(verifySignature(body, 'shh', null)).toBe(false)
    expect(verifySignature(body, 'shh', 'sha256=deadbeef')).toBe(false)
  })
})

describe('webhook mapping', () => {
  test('ignores bot senders', () => {
    const result = mapGithubWebhook(source, 'push', 'd1', {
      ref: 'refs/heads/main',
      sender: { login: 'dependabot[bot]' },
      commits: [{ id: 'abc', message: 'x', url: 'u' }],
    })
    expect(result.ignored).toBe(true)
  })

  test('maps a push to one grouped announcement', () => {
    const result = mapGithubWebhook(source, 'push', 'd2', {
      ref: 'refs/heads/main',
      compare: 'https://github.com/owner/repo/compare/a...b',
      sender: { login: 'ada' },
      commits: [
        {
          id: 'abcdef1',
          message: 'First',
          url: 'https://github.com/owner/repo/commit/abcdef1',
          author: { username: 'ada' },
        },
        {
          id: 'abcdef2',
          message: 'Second',
          url: 'https://github.com/owner/repo/commit/abcdef2',
          author: { username: 'bob' },
        },
      ],
    })
    expect(result.items).toHaveLength(1)
    expect(result.items[0]?.title).toContain('main: 2 commits')
    expect(result.items[0]?.summary).toContain('First')
    expect(result.items[0]?.externalId).toBe('webhook:d2')
  })

  test('maps merged pull requests and ignores unmerged closes', () => {
    const payload = {
      action: 'closed',
      pull_request: {
        number: 7,
        title: 'Add it',
        html_url: 'https://github.com/o/r/pull/7',
        merged: true,
        user: { login: 'ada' },
      },
      sender: { login: 'ada' },
    }
    expect(mapGithubWebhook(source, 'pull_request', 'd3', payload).items).toHaveLength(1)
    expect(
      mapGithubWebhook(source, 'pull_request', 'd4', {
        ...payload,
        pull_request: { ...payload.pull_request, merged: false },
      }).items,
    ).toHaveLength(0)
  })

  test('ignores unsupported events', () => {
    expect(mapGithubWebhook(source, 'workflow_run', 'd5', {}).ignored).toBe(true)
  })

  test('enforces the source repository and case-insensitive ignored actors', () => {
    const scoped: GithubWebhookSource = { ...source, repo: 'owner/repo', ignoredActors: ['Renovate'] }
    const push = (repo: string, login: string) => ({
      repository: { full_name: repo },
      ref: 'refs/heads/main',
      sender: { login },
      commits: [{ id: 'abcdef1', message: 'Hello', url: 'https://github.com/owner/repo/commit/abcdef1' }],
    })
    const mismatch = mapGithubWebhook(scoped, 'push', 'd1', push('other/repo', 'ada'))
    expect(mismatch.ignored).toBe(true)
    expect(mismatch.reason).toContain('repo mismatch')
    expect(mapGithubWebhook(scoped, 'push', 'd2', push('OWNER/REPO', 'renovate')).ignored).toBe(true)
    expect(mapGithubWebhook(scoped, 'push', 'd3', push('OWNER/REPO', 'Renovate')).ignored).toBe(true)
    expect(mapGithubWebhook(scoped, 'push', 'd4', push('OWNER/REPO', 'ada')).items).toHaveLength(1)
  })

  test('produces the same canonical object keys as the poller', () => {
    const github: GithubSource = {
      id: 'repo',
      type: 'github',
      repo: 'owner/repo',
      events: ['release', 'issue', 'pull'],
    }
    const scoped: GithubWebhookSource = { ...source, repo: 'owner/repo' }

    const polledRelease = mapRelease(github, {
      id: 9,
      tag_name: 'v1.0.0',
      name: 'Version 1',
      body: 'Notes',
      html_url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
      published_at: '2026-01-01T00:00:00Z',
      draft: false,
      prerelease: false,
    })
    const webRelease = mapGithubWebhook(scoped, 'release', 'd1', {
      action: 'published',
      repository: { full_name: 'OWNER/REPO' },
      sender: { login: 'ada' },
      release: {
        id: 9,
        tag_name: 'v1.0.0',
        name: 'Version 1',
        body: 'Notes',
        html_url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
        published_at: '2026-01-01T00:00:00Z',
        draft: false,
      },
    }).items[0]
    expect(webRelease?.dedupeKey).toBe('release:owner/repo:9')
    expect(webRelease?.dedupeKey).toBe(polledRelease?.dedupeKey)

    const polledIssue = mapIssue(github, {
      id: 1,
      number: 5,
      title: 'Bug',
      body: 'Details',
      html_url: 'https://github.com/owner/repo/issues/5',
      state: 'open',
      user: { login: 'ada' },
      labels: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    })
    const webIssue = mapGithubWebhook(scoped, 'issues', 'd2', {
      action: 'opened',
      repository: { full_name: 'owner/repo' },
      sender: { login: 'ada' },
      issue: {
        number: 5,
        title: 'Bug',
        body: 'Details',
        html_url: 'https://github.com/owner/repo/issues/5',
        updated_at: '2026-01-01T00:00:00Z',
      },
    }).items[0]
    expect(webIssue?.dedupeKey).toBe('issue:owner/repo:5')
    expect(webIssue?.dedupeKey).toBe(polledIssue?.dedupeKey)

    const polledPull = mapPull(github, {
      id: 2,
      number: 7,
      title: 'Pull',
      body: 'Details',
      html_url: 'https://github.com/owner/repo/pull/7',
      state: 'closed',
      merged_at: '2026-01-01T00:00:00Z',
      user: { login: 'ada' },
      labels: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    })
    const webPull = mapGithubWebhook(scoped, 'pull_request', 'd3', {
      action: 'closed',
      repository: { full_name: 'owner/repo' },
      sender: { login: 'ada' },
      pull_request: {
        number: 7,
        title: 'Pull',
        body: 'Details',
        html_url: 'https://github.com/owner/repo/pull/7',
        merged: true,
        user: { login: 'ada' },
        updated_at: '2026-01-01T00:00:00Z',
      },
    }).items[0]
    expect(webPull?.dedupeKey).toBe('pull:owner/repo:7')
    expect(webPull?.dedupeKey).toBe(polledPull?.dedupeKey)
  })
})
