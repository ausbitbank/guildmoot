import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadSourcesConfig } from '../src/config'

function configFile(value: unknown): { path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'guildmoot-sources-'))
  const path = join(dir, 'sources.json')
  writeFileSync(path, JSON.stringify(value))
  return { path, dir }
}

const base = {
  schemaVersion: 1,
  bot: { url: 'http://127.0.0.1:8790', token: '${ANNOUNCE_TOKEN}', defaultChannelKey: 'announcements' },
  http: { enabled: true, host: '127.0.0.1', port: 8791 },
  sources: [
    {
      id: 'blog',
      type: 'rss',
      url: 'https://example.com/feed.xml',
      channelKey: 'announcements',
      kind: 'announcement',
    },
  ],
}

describe('sources config', () => {
  test('loads a valid config and substitutes env', () => {
    const { path, dir } = configFile(base)
    try {
      const config = loadSourcesConfig(path, { ANNOUNCE_TOKEN: 'test-token' })
      expect(config.bot.token).toBe('test-token')
      expect(config.sources[0]?.channelKey).toBe('announcements')
      expect(config.baselineOnFirstRun).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('loads the shipped example with webhook auth', () => {
    const config = loadSourcesConfig(join(import.meta.dir, '..', 'sources.example.json'), {
      ANNOUNCE_TOKEN: 'test-token',
      WEBHOOK_TOKEN: 'test-webhook',
      GITHUB_WEBHOOK_SECRET: 'test-secret',
    })
    expect(config.sources).toHaveLength(8)
    expect(config.sources.find((source) => source.type === 'webhook')?.id).toBe('deploys')
    expect(config.sources.find((source) => source.type === 'github-webhook')?.id).toBe('repository-events')
    expect(config.sources.find((source) => source.type === 'hive')?.id).toBe('hive-devlog')
    expect(config.sources.find((source) => source.type === 'x')?.id).toBe('tweets')
    expect(config.digests[0]?.id).toBe('weekly')
    expect(config.digests[0]?.mode).toBe('merged-pulls')
    expect(config.alerts?.channelKey).toBe('devchat')
  })

  test('rejects a missing bot token', () => {
    const { path, dir } = configFile(base)
    try {
      expect(() => loadSourcesConfig(path, {})).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects duplicate ids and unauthenticated webhooks', () => {
    const { path, dir } = configFile({
      ...base,
      sources: [
        { id: 'x', type: 'rss', url: 'https://example.com/a.xml' },
        { id: 'x', type: 'webhook', path: '/hooks/x' },
      ],
    })
    try {
      expect(() => loadSourcesConfig(path, { ANNOUNCE_TOKEN: 'test-token' })).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects an invalid GitHub repo and RSS url', () => {
    const { path, dir } = configFile({
      ...base,
      sources: [
        { id: 'repo', type: 'github', repo: 'nope', events: ['release'] },
        { id: 'rss', type: 'rss', url: 'not-a-url' },
      ],
    })
    try {
      expect(() => loadSourcesConfig(path, { ANNOUNCE_TOKEN: 'test-token' })).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('digest scheduling and ignored actors', () => {
  const withDigest = (digest: Record<string, unknown>, github: Record<string, unknown> = {}) => ({
    ...base,
    sources: [{ ...base.sources[0], ...github }],
    digests: [
      {
        id: 'weekly',
        title: 'Weekly',
        channelKey: 'announcements',
        intervalHours: 168,
        windowHours: 168,
        mode: 'merged-pulls',
        repo: 'owner/name',
        ...digest,
      },
    ],
  })

  test('accepts cron, timezone, and ignored actors', () => {
    const { path, dir } = configFile(
      withDigest(
        { cron: '0 9 * * 1', timezone: 'Europe/Berlin', ignoredActors: ['dependabot[bot]'] },
        { ignoredActors: ['renovate[bot]'] },
      ),
    )
    try {
      const config = loadSourcesConfig(path, { ANNOUNCE_TOKEN: 'token' })
      expect(config.digests[0]?.cron).toBe('0 9 * * 1')
      expect(config.digests[0]?.timezone).toBe('Europe/Berlin')
      expect(config.digests[0]?.ignoredActors).toEqual(['dependabot[bot]'])
      expect((config.sources[0] as { ignoredActors?: string[] }).ignoredActors).toEqual(['renovate[bot]'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('rejects an invalid cron and timezone', () => {
    for (const digest of [{ cron: '0 9 * *' }, { timezone: 'Mars/Olympus' }, { cron: 'nope 9 * * 1' }]) {
      const { path, dir } = configFile(withDigest(digest))
      try {
        expect(() => loadSourcesConfig(path, { ANNOUNCE_TOKEN: 'token' })).toThrow()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  test('validates per-source cadence, TTL, dedupe groups, recovery, and digest catch-up', () => {
    const configured = {
      ...base,
      http: { ...base.http, adminToken: 'adm' },
      alerts: { channelKey: 'devchat', afterFailures: 2, cooldownSeconds: 120 },
      sources: [
        { ...base.sources[0], pollSeconds: 45, ttlSeconds: 120 },
        {
          id: 'repo',
          type: 'github',
          repo: 'owner/name',
          events: ['release'],
          pollSeconds: 60,
          ignoredActors: ['Renovate'],
          dedupeGroup: 'github-shared',
        },
        { id: 'ci', type: 'github-ci', repo: 'owner/name', notifyRecovery: true },
      ],
      digests: [
        {
          id: 'weekly',
          title: 'Weekly',
          channelKey: 'announcements',
          intervalHours: 168,
          windowHours: 168,
          catchUpMinutes: 15,
        },
      ],
    }
    const { path, dir } = configFile(configured)
    try {
      const config = loadSourcesConfig(path, { ANNOUNCE_TOKEN: 'token' })
      expect(config.sources[0]).toMatchObject({ pollSeconds: 45, ttlSeconds: 120 })
      expect(config.sources[1]).toMatchObject({
        pollSeconds: 60,
        ignoredActors: ['Renovate'],
        dedupeGroup: 'github-shared',
      })
      expect(config.sources[2]).toMatchObject({ notifyRecovery: true })
      expect(config.digests[0]?.catchUpMinutes).toBe(15)
      expect(config.alerts).toEqual({ channelKey: 'devchat', afterFailures: 2, cooldownSeconds: 120 })
      expect(config.adminToken).toBe('adm')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    const invalid = [
      { ...base, sources: [{ ...base.sources[0], pollSeconds: 29 }] },
      { ...base, sources: [{ ...base.sources[0], pollSeconds: 86_401 }] },
      { ...base, sources: [{ ...base.sources[0], ttlSeconds: 0 }] },
      {
        ...base,
        sources: [{ id: 'repo', type: 'github', repo: 'owner/name', events: ['release'], dedupeGroup: 'Bad_Group' }],
      },
      {
        ...base,
        sources: [{ id: 'repo', type: 'github', repo: 'owner/name', events: ['release'], ignoredActors: [''] }],
      },
      { ...base, sources: [{ id: 'ci', type: 'github-ci', repo: 'owner/name', notifyRecovery: 'yes' }] },
      {
        ...base,
        digests: [
          {
            id: 'weekly',
            title: 'Weekly',
            channelKey: 'announcements',
            intervalHours: 168,
            windowHours: 168,
            catchUpMinutes: -1,
          },
        ],
      },
    ]
    for (const value of invalid) {
      const file = configFile(value)
      try {
        expect(() => loadSourcesConfig(file.path, { ANNOUNCE_TOKEN: 'token' })).toThrow()
      } finally {
        rmSync(file.dir, { recursive: true, force: true })
      }
    }
  })
})
