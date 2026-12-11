import { describe, expect, test } from 'bun:test'
import { fetchGithub, groupCommits, mapCommit, mapIssue, mapPull, mapRelease } from '../src/adapters/github'
import type { GithubSource } from '../src/types'

const source: GithubSource = {
  id: 'repo',
  type: 'github',
  repo: 'owner/name',
  events: ['release', 'commit', 'issue', 'pull'],
  channelKey: 'github',
  kind: 'announcement',
}

const commit = (sha: string, login: string) => ({
  sha,
  html_url: `https://github.com/owner/name/commit/${sha}`,
  commit: { message: `change ${sha}`, author: { name: login, date: '2026-12-09T10:00:00Z' } },
  author: { login },
})

describe('GitHub adapter', () => {
  test('maps a release and skips drafts', () => {
    const item = mapRelease(source, {
      id: 1,
      tag_name: 'v1.2.0',
      name: 'Version 1.2',
      body: 'What changed.',
      html_url: 'https://github.com/owner/name/releases/tag/v1.2.0',
      published_at: '2026-12-09T10:00:00Z',
      draft: false,
      prerelease: false,
    })
    expect(item?.externalId).toBe('release:1')
    expect(item?.title).toBe('Version 1.2')
    expect(item?.summary).toBe('What changed.')
    expect(
      mapRelease(source, {
        id: 2,
        tag_name: 'v2',
        name: null,
        body: null,
        html_url: '',
        published_at: null,
        draft: true,
        prerelease: false,
      }),
    ).toBeNull()
  })

  test('maps a commit with a concise title', () => {
    const item = mapCommit(source, {
      sha: 'abcdef1234567890',
      html_url: 'https://github.com/owner/name/commit/abcdef',
      commit: {
        message: 'fix: handle empty feeds\n\nLonger explanation.',
        author: { name: 'Ada', date: '2026-12-09T10:00:00Z' },
      },
      author: { login: 'ada' },
    })
    expect(item.externalId).toBe('commit:abcdef1234567890')
    expect(item.title).toBe('fix: handle empty feeds')
    expect(item.summary).toBe('Longer explanation.')
    expect(item.publishedAt).toBe('2026-12-09T10:00:00Z')
  })

  test('maps an issue and ignores pull requests', () => {
    const issue = {
      id: 1,
      number: 12,
      title: 'Something broke',
      body: 'Steps to reproduce.',
      html_url: 'https://github.com/owner/name/issues/12',
      state: 'open',
      user: { login: 'ada' },
      labels: [{ name: 'bug' }],
      created_at: '2026-12-09T10:00:00Z',
      updated_at: '2026-12-09T11:00:00Z',
    }
    expect(mapIssue(source, issue)?.externalId).toBe('issue:12')
    expect(mapIssue(source, { ...issue, pull_request: {} })).toBeNull()
  })

  test('filters issues and pulls by label', () => {
    const filtered: GithubSource = { ...source, labels: ['release'] }
    const issue = {
      id: 1,
      number: 12,
      title: 'Something broke',
      body: null,
      html_url: 'https://github.com/owner/name/issues/12',
      state: 'open',
      user: null,
      labels: [{ name: 'bug' }],
      created_at: '2026-12-09T10:00:00Z',
      updated_at: '2026-12-09T11:00:00Z',
    }
    expect(mapIssue(filtered, issue)).toBeNull()
    expect(mapIssue(filtered, { ...issue, labels: [{ name: 'Release' }] })?.externalId).toBe('issue:12')
  })

  test('maps a pull request', () => {
    const item = mapPull(source, {
      id: 1,
      number: 7,
      title: 'Add feeds',
      body: 'Adds the bridge.',
      html_url: 'https://github.com/owner/name/pull/7',
      state: 'closed',
      merged_at: '2026-12-09T10:00:00Z',
      user: { login: 'ada' },
      labels: [],
      created_at: '2026-12-09T09:00:00Z',
      updated_at: '2026-12-09T10:00:00Z',
    })
    expect(item?.externalId).toBe('pull:7')
    expect(item?.summary).toContain('State: merged')
  })

  test('fetchGithub reads only the requested event endpoints', async () => {
    const calls: string[] = []
    const fakeFetch = (async (url: string | URL | Request) => {
      const href = String(url)
      calls.push(href)
      if (href.includes('/releases')) {
        return Response.json([
          {
            id: 1,
            tag_name: 'v1',
            name: 'v1',
            body: null,
            html_url: 'https://github.com/owner/name/releases/tag/v1',
            published_at: null,
            draft: false,
            prerelease: false,
          },
        ])
      }
      return Response.json([])
    }) as unknown as typeof fetch

    const items = await fetchGithub({ ...source, events: ['release'] }, { fetchImpl: fakeFetch })
    expect(items).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('/repos/owner/name/releases')
  })
})

describe('ignored actors', () => {
  test('skips the configured logins in a grouped commit post', () => {
    const item = groupCommits({ ...source, ignoredActors: ['noisy-bot'] }, [
      commit('1111111', 'ada'),
      commit('2222222', 'noisy-bot'),
      commit('3333333', 'renovate[bot]'),
    ])
    expect(item?.title).toContain('1 commit')
    expect(item?.summary).toContain('— ada')
    expect(item?.summary).not.toContain('noisy-bot')
    expect(item?.summary).not.toContain('renovate')
  })

  test('matches the ignore list case-insensitively', () => {
    const item = groupCommits({ ...source, ignoredActors: ['ADA'] }, [commit('1111111', 'ada')])
    expect(item).toBeNull()
  })
})

describe('grouped commit cursor', () => {
  // GitHub returns commits newest first. The stored cursor is the fourth commit,
  // so only 5555555 arrived after the previous post.
  const history = [
    commit('5555555', 'ada'),
    commit('4444444', 'ada'),
    commit('3333333', 'ada'),
    commit('2222222', 'ada'),
    commit('1111111', 'ada'),
  ]

  test('posts only commits newer than the stored cursor', () => {
    const item = groupCommits(source, history, { sha: '4444444', date: '2026-12-09T10:00:00Z' })
    expect(item).not.toBeNull()
    expect(item?.title).toBe('main: 1 commit')
    expect(item?.summary).toContain('5555555')
    for (const sha of ['4444444', '3333333', '2222222', '1111111']) {
      expect(item?.summary).not.toContain(sha)
    }
  })

  test('posts the full group when no cursor is stored', () => {
    const item = groupCommits(source, history)
    expect(item).not.toBeNull()
    expect(item?.title).toBe('main: 5 commits')
    expect(item?.summary).toContain('1111111')
  })

  test('posts the full group when the cursor is no longer on the branch', () => {
    // A force-push or rebase rewrites history: post rather than a false "0 commits".
    const item = groupCommits(source, history, { sha: 'deadbee' })
    expect(item).not.toBeNull()
    expect(item?.title).toBe('main: 5 commits')
  })

  test('returns nothing when the cursor is the newest commit', () => {
    // No new commits means no post, so the enqueue path stays empty.
    expect(groupCommits(source, history, { sha: '5555555' })).toBeNull()
  })

  test('fetchGithub passes the cursor through and queues nothing with no new commits', async () => {
    const fakeFetch = (async (url: string | URL | Request) => {
      expect(String(url)).toContain('/repos/owner/name/commits')
      return Response.json(history)
    }) as unknown as typeof fetch
    const items = await fetchGithub(
      { ...source, events: ['commit'] },
      { fetchImpl: fakeFetch, commitCursor: { sha: '5555555' } },
    )
    expect(items).toHaveLength(0)
  })
})
