import { createHmac } from 'node:crypto'
import { describe, expect, test } from 'bun:test'
import { mapGithubWebhook, verifySignature } from '../src/webhook-github'
import type { GithubWebhookSource } from '../src/types'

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
})
