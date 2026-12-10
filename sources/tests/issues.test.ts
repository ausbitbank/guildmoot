import { describe, expect, test } from 'bun:test'
import { allowedRepos, createIssue, validateIssueRequest } from '../src/issues'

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
