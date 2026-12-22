import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChannelType, type Client } from 'discord.js'
import { AnnouncementService } from '../src/announce'
import { runPruneCli, parseCutoff } from '../src/cli/prune'
import { Logger } from '../src/logger'
import { dueOccurrence, isValidTimeZone, nextOccurrence, parseCron, validateScheduleEntry } from '../src/schedule'
import { Store } from '../src/store'
import { fakeGuild, loadedPreset } from './helpers/fake-guild'

const GUILD = '1'.repeat(18)
const MINUTE_MS = 60_000

let store: Store

function raw(target: Store): Database {
  return (target as unknown as { db: Database }).db
}

function backdate(table: string, column: string, id: number, iso: string): void {
  raw(store).query(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(iso, id)
}

beforeEach(() => {
  store = Store.open(':memory:', GUILD)
})

afterEach(() => {
  store.close()
})

describe('persistent audit trail', () => {
  test('records actions with filters, truncation, and member lookup', () => {
    const old = new Date(Date.now() - 10 * 86_400_000).toISOString()
    const first = store.addAudit({
      actorId: 'mod-1',
      action: 'warning.create',
      targetId: 'member-1',
      detail: { reason: 'x'.repeat(1500) },
      discordMessageId: 'message-1',
    })
    store.addAudit({ actorId: 'mod-2', action: 'report.resolve', targetId: 'member-2', detail: { note: 'done' } })
    store.addAudit({ actorId: 'member-1', action: 'appeal.create', targetId: 'member-1', detail: { appealId: 1 } })
    backdate('audit_log', 'created_at', first, old)

    const recent = store.auditSince(new Date(Date.now() - 60_000).toISOString())
    expect(recent.map((entry) => entry.action)).toEqual(['appeal.create', 'report.resolve'])
    expect(store.auditSince(new Date(0).toISOString(), { action: 'warning.create', limit: 1 })).toHaveLength(1)
    const warning = store.auditSince(new Date(0).toISOString(), { action: 'warning.create' })[0]!
    expect(warning.detail?.length).toBeLessThanOrEqual(1000)
    expect(warning.detail).toContain('x'.repeat(10))
    expect(warning.discord_message_id).toBe('message-1')
    expect(store.auditForMember('member-1').map((entry) => entry.action)).toEqual(['appeal.create', 'warning.create'])
    expect(store.auditForMember('member-1', 1)).toHaveLength(1)

    store.pruneAudit(new Date(Date.now() - 5 * 86_400_000).toISOString())
    expect(store.auditSince(new Date(0).toISOString()).some((entry) => entry.id === first)).toBe(false)
  })

  test('caps per-target retention', () => {
    for (let index = 0; index < 505; index += 1) {
      store.addAudit({ actorId: 'mod', action: 'warning.note', targetId: 'noisy-member', detail: { index } })
    }
    const rows = store.auditSince(new Date(0).toISOString(), { targetId: 'noisy-member', limit: 500 })
    expect(rows).toHaveLength(500)
    expect(rows[0]?.detail).toBe(JSON.stringify({ index: 504 }))
  })
})

describe('warning expiry and totals', () => {
  test('active count honors the expiry window while totals keep lifetime', () => {
    const oldId = store.addWarning('member', 'mod', 'old')
    store.addWarning('member', 'mod', 'new')
    backdate('warnings', 'created_at', oldId, new Date(Date.now() - 100 * 86_400_000).toISOString())
    expect(store.warningCount('member', 90)).toBe(1)
    expect(store.warningCount('member', 0)).toBe(2)
    expect(store.warningTotals('member')).toBe(2)
  })
})

describe('reports lifecycle', () => {
  test('stores resolver note and timestamps and exposes response metrics', () => {
    const report = store.createReport({ reporterId: 'reporter', targetId: 'target', reason: 'Spam' })
    const createdAt = new Date(Date.now() - 5 * MINUTE_MS).toISOString()
    raw(store).query('UPDATE reports SET created_at = ? WHERE id = ?').run(createdAt, report.id)
    store.claimReport(report.id, 'mod-1')
    const claimed = store.report(report.id)!
    expect(claimed.status).toBe('claimed')
    expect(claimed.claimed_by).toBe('mod-1')
    expect(claimed.claimed_at).toBeTruthy()

    store.resolveReport(report.id, 'mod-2', '  handled privately  ')
    const resolved = store.report(report.id)!
    expect(resolved.status).toBe('resolved')
    expect(resolved.resolved_by).toBe('mod-2')
    expect(resolved.resolution).toBe('handled privately')
    expect(resolved.resolved_at).toBeTruthy()

    const metrics = store.reportMetrics()
    expect(metrics.open).toBe(0)
    expect(metrics.unclaimed).toBe(0)
    expect(metrics.firstResponseCount).toBe(1)
    expect(metrics.firstResponseSeconds).toBeGreaterThanOrEqual(0)

    store.createReport({ reporterId: 'reporter', targetId: 'target', reason: 'Open one' })
    const openMetrics = store.reportMetrics()
    expect(openMetrics.open).toBe(1)
    expect(openMetrics.unclaimed).toBe(1)
    expect(openMetrics.oldestAgeHours).toBe(0)
  })
})

describe('appeal outcomes', () => {
  test('stores outcome, note, reviewer and action reference', () => {
    const appeal = store.createAppeal({
      memberId: 'member',
      action: 'Warning',
      reason: 'Please review',
      actionRef: 'https://discord.com/channels/1/2/3',
    })
    expect(appeal.action_ref).toContain('/channels/')
    store.resolveAppeal(appeal.id, 'reviewer', 'reduced', '  shortened  ', 'warning #12')
    const resolved = store.appeal(appeal.id)!
    expect(resolved.status).toBe('resolved')
    expect(resolved.reviewer_id).toBe('reviewer')
    expect(resolved.outcome).toBe('reduced')
    expect(resolved.resolution_note).toBe('shortened')
    expect(resolved.action_ref).toBe('warning #12')
    expect(resolved.resolved_at).toBeTruthy()
  })
})

describe('help thread tracking', () => {
  test('claim, first response and solve keep metadata intact', () => {
    const createdAt = new Date(Date.now() - 10 * MINUTE_MS).toISOString()
    store.registerHelpThread({
      threadId: 'thread-1',
      channelId: 'help-channel',
      authorId: 'owner',
      title: 'How do I install it?',
      createdAt,
    })
    store.claimHelpThread('thread-1', 'helper')
    store.recordHelpFirstResponse('thread-1')
    store.markHelpSolved('thread-1')
    const thread = store.helpThread('thread-1')!
    expect(thread.claimed_by).toBe('helper')
    expect(thread.claimed_at).toBeTruthy()
    expect(thread.first_response_at).toBeTruthy()
    expect(thread.solved_at).toBeTruthy()
    const stats = store.helpFirstResponseStats()
    expect(stats.count).toBe(1)
    expect(stats.averageSeconds).toBeGreaterThanOrEqual(0)
  })
})

describe('suggestion status events', () => {
  test('logs transitions and ignores unchanged updates', () => {
    store.createSuggestion({ threadId: 's1', channelId: 'suggestions', authorId: 'author', title: 'Add dark mode' })
    store.setSuggestionStatus('s1', 'planned', 'Looks good', 'mod-1')
    store.setSuggestionStatus('s1', 'planned', 'Again', 'mod-2')
    store.setSuggestionStatus('s1', 'shipped', 'Released', 'mod-2')
    const events = store.suggestionEvents('s1')
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      from_status: 'planned',
      to_status: 'shipped',
      note: 'Released',
      actor_id: 'mod-2',
    })
    expect(events[1]).toMatchObject({
      from_status: 'idea',
      to_status: 'planned',
      note: 'Looks good',
      actor_id: 'mod-1',
    })
  })
})

describe('invite attribution and AutoMod events', () => {
  test('aggregates joins by invite, inviter and channel', () => {
    const at = new Date().toISOString()
    store.addJoin('m1', at, { inviteCode: 'abc', inviterId: 'inviter', channelId: 'channel' })
    store.addJoin('m2', at, { inviteCode: 'abc', inviterId: 'inviter', channelId: 'channel' })
    store.addJoin('m3', at)
    expect(store.joinAttributionSince(new Date(Date.now() - 60_000).toISOString())).toEqual([
      { invite_code: 'abc', inviter_id: 'inviter', channel_id: 'channel', joins: 2 },
      { invite_code: null, inviter_id: null, channel_id: null, joins: 1 },
    ])
  })

  test('tracks verdicts once and reports noisy rules', () => {
    for (let index = 0; index < 5; index += 1) {
      const id = store.recordAutomodEvent({
        ruleName: 'blocked-links',
        actionType: 'block_message',
        memberId: 'member',
        matchedKeyword: 'example',
      })
      store.setAutomodVerdict(id, 'false_positive', 'mod')
      store.setAutomodVerdict(id, 'good_catch', 'other-mod')
    }
    expect(store.automodEvent(1)?.verdict).toBe('false_positive')
    const stats = store.automodRuleStats()
    expect(stats[0]).toMatchObject({ ruleName: 'blocked-links', total: 5, falsePositives: 5, goodCatches: 0 })
    expect(store.noisyAutomodRules().map((rule) => rule.ruleName)).toEqual(['blocked-links'])
    expect(store.noisyAutomodRules(6)).toEqual([])
  })
})

describe('schedule validation and occurrences', () => {
  test('parses restricted cron and validates entries', () => {
    expect(parseCron('*/15 9-17 * * 1-5')).not.toBeNull()
    expect(parseCron('0 9 * *')).toBeNull()
    expect(parseCron('0 9 * * MON')).toBeNull()
    expect(isValidTimeZone('UTC')).toBe(true)
    expect(isValidTimeZone('Not/AZone')).toBe(false)
    const loaded = loadedPreset()
    const valid = validateScheduleEntry(
      {
        name: 'weekly-check-in',
        everyHours: 24,
        timezone: 'UTC',
        channelKey: 'announcements',
        title: 'Check in',
        summary: 'Share progress',
      },
      loaded,
      0,
    )
    expect(valid.problems).toEqual([])
    expect(valid.entry?.name).toBe('weekly-check-in')
    const invalid = validateScheduleEntry(
      { name: 'bad', everyHours: 1, cron: '0 9 * * *', timezone: 'Nope', channelKey: 'Bad Key' },
      loaded,
      0,
    )
    expect(invalid.entry).toBeUndefined()
    expect(invalid.problems.length).toBeGreaterThanOrEqual(4)
  })

  test('everyHours occurrences are stable and cron matches local timezone', () => {
    const periodic = {
      name: 'ping',
      everyHours: 6,
      timezone: 'UTC',
      channelKey: 'announcements',
      title: 'Ping',
      summary: 'Pong',
    }
    const now = Date.UTC(2026, 0, 1, 7, 0, 0)
    expect(dueOccurrence(periodic, now)?.externalId).toBe('ping:2026-01-01T06:00:00.000Z')
    expect(nextOccurrence(periodic, now)?.toISOString()).toBe('2026-01-01T12:00:00.000Z')

    const daily = {
      name: 'daily',
      cron: '0 9 * * *',
      timezone: 'UTC',
      channelKey: 'announcements',
      title: 'Morning',
      summary: 'Hello',
    }
    expect(nextOccurrence(daily, Date.UTC(2026, 0, 1, 10, 0, 0))?.toISOString()).toBe('2026-01-02T09:00:00.000Z')
    expect(dueOccurrence(daily, Date.UTC(2026, 0, 1, 9, 0, 30))?.externalId).toBe('daily:UTC:2026-01-01T09:00')
    expect(dueOccurrence(daily, Date.UTC(2026, 0, 1, 10, 0, 0))).toBeNull()
  })
})

describe('announcements record audit rows', () => {
  test('records posted announcements and skips duplicates without extra audit rows', async () => {
    const guild = fakeGuild()
    const channel = await guild.channels.create({ name: 'announcements', type: ChannelType.GuildText })
    store.setManaged('channel', 'announcements', channel.id)
    const service = new AnnouncementService(
      { channels: guild.channels } as unknown as Client,
      store,
      new Logger('error'),
    )
    const first = await service.post(guild, {
      title: 'Maintenance',
      summary: 'Tonight at 22:00',
      actorId: 'mod-1',
    })
    expect(first.skipped).toBe(false)
    const posted = store.auditSince(new Date(Date.now() - 60_000).toISOString(), { action: 'announce.post' })
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ actor_id: 'mod-1', discord_message_id: first.messageId })

    await service.post(guild, { title: 'Feed', summary: 'Item', source: 'feed', externalId: 'item-1' })
    const skipped = await service.post(guild, {
      title: 'Feed',
      summary: 'Item',
      source: 'feed',
      externalId: 'item-1',
    })
    expect(skipped.skipped).toBe(true)
    expect(store.auditSince(new Date(Date.now() - 60_000).toISOString(), { action: 'announce.post' })).toHaveLength(2)
  })
})

describe('prune and member erasure', () => {
  test('prune dry-run reports counts without deleting and applies on request', () => {
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString()
    const warningId = store.addWarning('member', 'mod', 'old')
    backdate('warnings', 'created_at', warningId, old)
    store.addJoin('member', old)
    const dry = store.prune({
      beforeIso: new Date().toISOString(),
      joinsBeforeIso: new Date().toISOString(),
      dryRun: true,
    })
    expect(dry.warnings).toBe(1)
    expect(dry.joins).toBe(1)
    expect(store.warningTotals('member')).toBe(1)
    expect(store.joinsSince(new Date(0).toISOString())).toBe(1)

    const applied = store.prune({
      beforeIso: new Date().toISOString(),
      joinsBeforeIso: new Date().toISOString(),
    })
    expect(applied).toMatchObject({ warnings: 1, joins: 1 })
    expect(store.warningTotals('member')).toBe(0)
    expect(store.joinsSince(new Date(0).toISOString())).toBe(0)
  })

  test('eraseMember is transactional and supports dry-run', () => {
    store.addWarning('member', 'mod', 'reason')
    store.addJoin('member')
    store.addAudit({ actorId: 'member', action: 'appeal.create', targetId: 'member' })
    const dry = store.eraseMember('member', { dryRun: true })
    expect(dry.warnings).toBe(1)
    expect(store.warningTotals('member')).toBe(1)
    const erased = store.eraseMember('member')
    expect(erased.warnings).toBe(1)
    expect(erased.audit).toBe(1)
    expect(store.warningTotals('member')).toBe(0)
    expect(store.joinsSince(new Date(0).toISOString())).toBe(0)
  })

  test('CLI parses cutoffs, defaults to dry-run and masks the member id', () => {
    expect(parseCutoff('30d', '--older-than', Date.UTC(2026, 1, 1))).toBe(
      new Date(Date.UTC(2026, 1, 1) - 30 * 86_400_000).toISOString(),
    )
    expect(() => parseCutoff('tomorrow', '--older-than')).toThrow()

    const dir = mkdtempSync(join(tmpdir(), 'guildmoot-prune-'))
    const path = join(dir, 'store.sqlite')
    const member = '123456789012345'.padEnd(18, '0')
    try {
      const disk = Store.open(path, GUILD)
      const warningId = disk.addWarning(member, 'mod', 'old')
      ;(disk as unknown as { db: Database }).db
        .query('UPDATE warnings SET created_at = ? WHERE id = ?')
        .run(new Date(Date.now() - 40 * 86_400_000).toISOString(), warningId)
      disk.close()

      const env = { DATABASE_PATH: path, DISCORD_GUILD_ID: GUILD }
      const dry = runPruneCli(['--older-than', '30d'], env)
      expect(dry.exitCode).toBe(0)
      expect(dry.output.join('\n')).toContain('Dry run only')
      const mask = runPruneCli(['--member', member], env)
      expect(mask.exitCode).toBe(0)
      expect(mask.output.join('\n')).not.toContain(member)

      const check = Store.open(path, GUILD)
      expect(check.warningTotals(member)).toBe(1)
      check.close()

      const yes = runPruneCli(['--older-than', '30d', '--yes'], env)
      expect(yes.exitCode).toBe(0)
      const after = Store.open(path, GUILD)
      expect(after.warningTotals(member)).toBe(0)
      after.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
