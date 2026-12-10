import { describe, expect, test } from 'bun:test'
import {
  buildIssueBody,
  issueDraftUrl,
  issueLabels,
  issueRepos,
  redact,
  redactionPatterns,
} from '../src/issues'
import type { Preset } from '../src/types'

const preset = (extra: Partial<Preset> = {}): Preset =>
  ({
    schemaVersion: 1,
    id: 'test',
    name: 'Test',
    description: 'A test preset that is long enough to pass.',
    risk: 'low',
    categories: [],
    roles: [],
    channels: [],
    onboarding: { welcomeChannel: 'w', rulesChannel: 'r', roleMenuChannel: 'b' },
    automod: { enabled: false, rules: [] },
    copy: {},
    ...extra,
  }) as Preset

const WIF = '5Kd3NBUAdUnhyzenEwVLy9pBKxSwXvE9FMPyR4UKZvpe6E3AgLr'

describe('issue redaction', () => {
  test('redacts a WIF private key', () => {
    expect(redact(`key is ${WIF} keep it safe`)).toBe('key is [redacted] keep it safe')
  })

  test('redacts a 64-character hex secret', () => {
    const hex = 'a'.repeat(64)
    expect(redact(`0x${hex}`)).toBe('[redacted]')
    expect(redact(hex)).toBe('[redacted]')
  })

  test('accepts extra patterns and ignores invalid ones', () => {
    const patterns = redactionPatterns('secret-\\d+, (')
    expect(redact('token secret-42', patterns)).toBe('token [redacted]')
  })
})

describe('buildIssueBody', () => {
  test('includes summary, steps, and a transcript with links', () => {
    const body = buildIssueBody(
      { title: 'Bug', summary: 'It broke.', steps: '1. Click', repo: 'o/r' },
      [
        { authorName: 'Ada', content: 'It is broken', createdAt: '2026-01-01T00:00:00Z', url: 'https://discord.test/1' },
        { authorName: 'Bob', content: '', createdAt: '2026-01-01T00:01:00Z', attachments: ['https://cdn.test/a.png'] },
      ],
    )
    expect(body).toContain('It broke.')
    expect(body).toContain('1. Click')
    expect(body).toContain('**Ada**')
    expect(body).toContain('https://discord.test/1')
    expect(body).toContain('(no text)')
    expect(body).toContain('https://cdn.test/a.png')
    expect(body).toContain('Thread transcript')
  })

  test('caps the transcript to the most recent messages', () => {
    const messages = Array.from({ length: 10 }, (_, index) => ({
      authorName: `User ${index}`,
      content: `Message ${index}`,
      createdAt: '2026-01-01T00:00:00Z',
    }))
    const body = buildIssueBody({ title: 't', summary: 's', repo: 'o/r' }, messages, { maxMessages: 3 })
    expect(body).toContain('Message 9')
    expect(body).not.toContain('Message 5')
  })
})

describe('issue configuration', () => {
  test('prefers preset repositories and falls back to one repo', () => {
    expect(issueRepos(preset({ integrations: { github: { issueRepos: [{ name: 'App', value: 'o/app' }] } } }))).toEqual([
      { name: 'App', value: 'o/app' },
    ])
    expect(issueRepos(preset(), 'o/fallback')).toEqual([{ name: 'o/fallback', value: 'o/fallback' }])
    expect(issueRepos(preset())).toEqual([])
  })

  test('adds enhancement for suggestions without duplicating it', () => {
    const configured = preset({ integrations: { github: { issueLabels: ['bug'] } } })
    expect(issueLabels(configured, true)).toEqual(['bug', 'enhancement'])
    expect(issueLabels(configured, false)).toEqual(['bug'])
  })
})

describe('issueDraftUrl', () => {
  test('builds a prefilled new-issue URL', () => {
    const url = new URL(issueDraftUrl('o/r', 'Title here', 'Body', ['bug', 'enhancement']))
    expect(url.pathname).toBe('/o/r/issues/new')
    expect(url.searchParams.get('title')).toBe('Title here')
    expect(url.searchParams.get('labels')).toBe('bug,enhancement')
  })
})
