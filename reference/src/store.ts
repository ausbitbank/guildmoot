import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { nowIso } from './util/time'

export interface WarningRecord {
  id: number
  guild_id: string
  target_id: string
  moderator_id: string
  reason: string
  created_at: string
}

export interface ReportRecord {
  id: number
  guild_id: string
  reporter_id: string
  target_id: string
  reason: string
  link: string | null
  status: 'open' | 'claimed' | 'resolved'
  claimed_by: string | null
  created_at: string
  resolved_at: string | null
  channel_id: string | null
  message_id: string | null
  resolved_by: string | null
  resolution: string | null
  claimed_at: string | null
}

export type AppealOutcome = 'upheld' | 'reduced' | 'reversed'

export interface AppealRecord {
  id: number
  guild_id: string
  member_id: string
  action: string
  reason: string
  status: 'open' | 'resolved'
  reviewer_id: string | null
  created_at: string
  resolved_at: string | null
  channel_id: string | null
  message_id: string | null
  outcome: AppealOutcome | null
  resolution_note: string | null
  action_ref: string | null
}

export interface HelpThreadRecord {
  thread_id: string
  guild_id: string
  channel_id: string
  author_id: string
  title: string
  created_at: string
  solved_at: string | null
  nudged_at: string | null
  claimed_by: string | null
  claimed_at: string | null
  escalated_at: string | null
  first_response_at: string | null
}

export type SuggestionStatus = 'idea' | 'planned' | 'shipped' | 'declined'

export interface SuggestionRecord {
  thread_id: string
  guild_id: string
  channel_id: string
  author_id: string
  title: string
  status: SuggestionStatus
  created_at: string
  updated_at: string
}

export interface SuggestionApprovalRecord {
  thread_id: string
  guild_id: string
  status: 'pending' | 'approved' | 'rejected'
  decision_id: string | null
  summary: string | null
  score: string | null
  rationale: string | null
  message_id: string | null
  requested_at: string
  resolved_at: string | null
  resolved_by: string | null
  note: string | null
}

export interface AnnouncementRecord {
  id: number
  guild_id: string
  source: string | null
  external_id: string | null
  kind: string
  title: string
  url: string | null
  channel_id: string
  message_id: string
  created_at: string
}

export interface Stats {
  warnings: number
  openReports: number
  handledReports: number
  helpPosts: number
  helpSolved: number
  suggestions: number
  joins: number
  unclaimedReports: number
  oldestReportAgeHours: number | null
  reportFirstResponseSeconds: number | null
  helpFirstResponseSeconds: number | null
  helpFirstResponses: number
  staleSuggestions: number
}

export interface AuditRecord {
  id: number
  guild_id: string
  actor_id: string
  action: string
  target_id: string | null
  detail: string | null
  created_at: string
  discord_message_id: string | null
}

export interface SuggestionEventRecord {
  id: number
  guild_id: string
  thread_id: string
  from_status: string | null
  to_status: string
  note: string | null
  actor_id: string | null
  created_at: string
}

export interface AutomodEventRecord {
  id: number
  guild_id: string
  rule_name: string
  action_type: string
  channel_id: string | null
  member_id: string | null
  matched_keyword: string | null
  verdict: string | null
  verdict_by: string | null
  verdict_at: string | null
  created_at: string
  channel_message_id: string | null
}

export interface AutomodRuleStats {
  ruleName: string
  total: number
  falsePositives: number
  goodCatches: number
}

export interface EventRecord {
  id: number
  guild_id: string
  title: string
  starts_at: string
  duration_minutes: number
  description: string | null
  channel_key: string
  role_key: string | null
  created_by: string | null
  created_at: string
  canceled_at: string | null
  reminded_at: string | null
  started_at: string | null
}

export interface JoinAttribution {
  invite_code: string | null
  inviter_id: string | null
  channel_id: string | null
  joins: number
}

export interface PruneResult {
  warnings: number
  reports: number
  appeals: number
  helpThreads: number
  suggestions: number
  suggestionEvents: number
  announcements: number
  audit: number
  automodEvents: number
  events: number
  joins: number
}

export interface EraseResult {
  warnings: number
  reports: number
  appeals: number
  helpThreads: number
  suggestions: number
  suggestionEvents: number
  audit: number
  automodEvents: number
  joins: number
}

export interface IssueLinkRecord {
  thread_id: string
  guild_id: string
  repo: string
  issue_number: number | null
  issue_url: string
  title: string
  created_at: string
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS managed (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  discord_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, key)
);
CREATE TABLE IF NOT EXISTS warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  moderator_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS warnings_target ON warnings (guild_id, target_id, created_at);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  reporter_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  link TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  claimed_by TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  channel_id TEXT,
  message_id TEXT,
  resolved_by TEXT,
  resolution TEXT,
  claimed_at TEXT
);
CREATE INDEX IF NOT EXISTS reports_status ON reports (guild_id, status, created_at);
CREATE TABLE IF NOT EXISTS appeals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  reviewer_id TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  channel_id TEXT,
  message_id TEXT,
  outcome TEXT,
  resolution_note TEXT,
  action_ref TEXT
);
CREATE TABLE IF NOT EXISTS help_threads (
  thread_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  solved_at TEXT,
  nudged_at TEXT,
  claimed_by TEXT,
  claimed_at TEXT,
  escalated_at TEXT,
  first_response_at TEXT
);
CREATE TABLE IF NOT EXISTS suggestions (
  thread_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idea',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS suggestion_approvals (
  thread_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_id TEXT,
  summary TEXT,
  score TEXT,
  rationale TEXT,
  message_id TEXT,
  requested_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT,
  note TEXT
);
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  source TEXT,
  external_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS announcements_dedupe
  ON announcements (source, external_id)
  WHERE source IS NOT NULL AND external_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS joins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  invite_code TEXT,
  inviter_id TEXT,
  channel_id TEXT
);
CREATE INDEX IF NOT EXISTS joins_time ON joins (guild_id, joined_at);
CREATE TABLE IF NOT EXISTS issue_links (
  thread_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  repo TEXT NOT NULL,
  issue_number INTEGER,
  issue_url TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL,
  discord_message_id TEXT
);
CREATE INDEX IF NOT EXISTS audit_log_time ON audit_log (guild_id, created_at);
CREATE INDEX IF NOT EXISTS audit_log_target ON audit_log (guild_id, target_id, created_at);
CREATE TABLE IF NOT EXISTS suggestion_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS suggestion_events_thread ON suggestion_events (thread_id, created_at);
CREATE TABLE IF NOT EXISTS automod_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  action_type TEXT NOT NULL,
  channel_id TEXT,
  member_id TEXT,
  matched_keyword TEXT,
  verdict TEXT,
  verdict_by TEXT,
  verdict_at TEXT,
  created_at TEXT NOT NULL,
  channel_message_id TEXT
);
CREATE INDEX IF NOT EXISTS automod_events_rule ON automod_events (guild_id, rule_name);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  description TEXT,
  channel_key TEXT NOT NULL DEFAULT 'events',
  role_key TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  canceled_at TEXT,
  reminded_at TEXT,
  started_at TEXT
);
CREATE INDEX IF NOT EXISTS events_start ON events (guild_id, starts_at);
`

class DryRunRollback extends Error {
  constructor() {
    super('dry-run rollback')
  }
}
const DRY_RUN_ROLLBACK = new DryRunRollback()

function asSuggestionStatus(value: string): SuggestionStatus {
  return value === 'planned' || value === 'shipped' || value === 'declined' ? value : 'idea'
}

function mapSuggestion(row: SuggestionRecord | null | undefined): SuggestionRecord | undefined {
  if (!row) return undefined
  return { ...row, status: asSuggestionStatus((row as unknown as { status: string }).status) }
}

function mapReport(row: ReportRecord | null | undefined): ReportRecord | undefined {
  if (!row) return undefined
  const status = (row as unknown as { status: string }).status
  const coerced = status === 'claimed' || status === 'resolved' ? status : 'open'
  return { ...row, status: coerced }
}

function mapAppeal(row: AppealRecord | null | undefined): AppealRecord | undefined {
  if (!row) return undefined
  const status = (row as unknown as { status: string }).status
  return { ...row, status: status === 'resolved' ? 'resolved' : 'open' }
}

export class Store {
  private readonly db: Database

  private constructor(
    path: string,
    private readonly guildId: string,
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path, { create: true })
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;')
  }

  /** Open a store and apply the schema once, explicitly, at startup or in a test. */
  static open(path: string, guildId: string): Store {
    const store = new Store(path, guildId)
    store.ensureSchema()
    return store
  }

  private ensureSchema(): void {
    this.db.exec(SCHEMA)
    this.migrate()
  }

  private addColumn(table: string, column: string, definition: string): void {
    const columns = this.db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]
    if (!columns.some((entry) => entry.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    }
  }

  private migrate(): void {
    this.addColumn('appeals', 'channel_id', 'TEXT')
    this.addColumn('appeals', 'message_id', 'TEXT')
    this.addColumn('appeals', 'outcome', 'TEXT')
    this.addColumn('appeals', 'resolution_note', 'TEXT')
    this.addColumn('appeals', 'action_ref', 'TEXT')
    this.addColumn('reports', 'resolved_by', 'TEXT')
    this.addColumn('reports', 'resolution', 'TEXT')
    this.addColumn('reports', 'claimed_at', 'TEXT')
    this.addColumn('help_threads', 'claimed_by', 'TEXT')
    this.addColumn('help_threads', 'claimed_at', 'TEXT')
    this.addColumn('help_threads', 'escalated_at', 'TEXT')
    this.addColumn('help_threads', 'first_response_at', 'TEXT')
    this.addColumn('joins', 'invite_code', 'TEXT')
    this.addColumn('joins', 'inviter_id', 'TEXT')
    this.addColumn('joins', 'channel_id', 'TEXT')
  }

  close(): void {
    this.db.close()
  }

  get(key: string): string | undefined {
    const row = this.db.query('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | null
    return row?.value
  }

  set(key: string, value: string): void {
    this.db
      .query('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  delete(key: string): void {
    this.db.query('DELETE FROM settings WHERE key = ?').run(key)
  }

  setManaged(kind: string, key: string, discordId: string): void {
    this.db
      .query(
        `INSERT INTO managed (kind, key, discord_id, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(kind, key) DO UPDATE SET discord_id = excluded.discord_id, updated_at = excluded.updated_at`,
      )
      .run(kind, key, discordId, nowIso())
  }

  managed(kind: string, key: string): string | undefined {
    const row = this.db.query('SELECT discord_id FROM managed WHERE kind = ? AND key = ?').get(kind, key) as {
      discord_id: string
    } | null
    return row?.discord_id
  }

  managedIds(kind: string): Map<string, string> {
    const rows = this.db.query('SELECT key, discord_id FROM managed WHERE kind = ?').all(kind) as {
      key: string
      discord_id: string
    }[]
    return new Map(rows.map((row) => [row.key, row.discord_id]))
  }

  deleteManaged(kind: string, key: string): void {
    this.db.query('DELETE FROM managed WHERE kind = ? AND key = ?').run(kind, key)
  }

  addWarning(targetId: string, moderatorId: string, reason: string): number {
    const result = this.db
      .query('INSERT INTO warnings (guild_id, target_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(this.guildId, targetId, moderatorId, reason, nowIso())
    return Number(result.lastInsertRowid)
  }

  warningCount(targetId: string, expiryDays = 0): number {
    if (expiryDays > 0) {
      const cutoff = new Date(Date.now() - expiryDays * 86_400_000).toISOString()
      const row = this.db
        .query('SELECT COUNT(*) AS count FROM warnings WHERE guild_id = ? AND target_id = ? AND created_at >= ?')
        .get(this.guildId, targetId, cutoff) as { count: number }
      return row.count
    }
    return this.warningTotals(targetId)
  }

  warningTotals(targetId: string): number {
    const row = this.db
      .query('SELECT COUNT(*) AS count FROM warnings WHERE guild_id = ? AND target_id = ?')
      .get(this.guildId, targetId) as { count: number }
    return row.count
  }

  warningsFor(targetId: string, limit = 20): WarningRecord[] {
    return this.db
      .query('SELECT * FROM warnings WHERE guild_id = ? AND target_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(this.guildId, targetId, limit) as WarningRecord[]
  }

  warningsSince(iso: string): number {
    const row = this.db
      .query('SELECT COUNT(*) AS count FROM warnings WHERE guild_id = ? AND created_at >= ?')
      .get(this.guildId, iso) as { count: number }
    return row.count
  }

  createReport(input: { reporterId: string; targetId: string; reason: string; link?: string }): ReportRecord {
    const result = this.db
      .query(
        'INSERT INTO reports (guild_id, reporter_id, target_id, reason, link, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(this.guildId, input.reporterId, input.targetId, input.reason, input.link ?? null, nowIso())
    return this.report(Number(result.lastInsertRowid))!
  }

  report(id: number): ReportRecord | undefined {
    return mapReport(
      this.db.query('SELECT * FROM reports WHERE id = ? AND guild_id = ?').get(id, this.guildId) as ReportRecord | null,
    )
  }

  claimReport(id: number, moderatorId: string): void {
    this.db
      .query(
        `UPDATE reports
         SET status = 'claimed', claimed_by = ?, claimed_at = COALESCE(claimed_at, ?)
         WHERE id = ? AND guild_id = ? AND status = 'open'`,
      )
      .run(moderatorId, nowIso(), id, this.guildId)
  }

  resolveReport(id: number, moderatorId: string, resolution?: string): void {
    this.db
      .query(
        `UPDATE reports
         SET status = 'resolved',
             claimed_by = COALESCE(claimed_by, ?),
             resolved_by = ?,
             resolution = ?,
             resolved_at = COALESCE(resolved_at, ?)
         WHERE id = ? AND guild_id = ?`,
      )
      .run(moderatorId, moderatorId, resolution?.trim() || null, nowIso(), id, this.guildId)
  }

  reportMetrics(): {
    open: number
    unclaimed: number
    oldestAgeHours: number | null
    firstResponseSeconds: number | null
    firstResponseCount: number
  } {
    const open = this.db
      .query("SELECT COUNT(*) AS count FROM reports WHERE guild_id = ? AND status IN ('open', 'claimed')")
      .get(this.guildId) as { count: number }
    const unclaimed = this.db
      .query("SELECT COUNT(*) AS count FROM reports WHERE guild_id = ? AND status = 'open'")
      .get(this.guildId) as { count: number }
    const oldest = this.db
      .query(
        "SELECT created_at FROM reports WHERE guild_id = ? AND status IN ('open', 'claimed') ORDER BY created_at ASC LIMIT 1",
      )
      .get(this.guildId) as { created_at: string } | null
    const oldestAgeHours = oldest
      ? Math.max(0, Math.round((Date.now() - Date.parse(oldest.created_at)) / 3_600_000))
      : null
    const response = this.db
      .query(
        `SELECT AVG((julianday(COALESCE(claimed_at, resolved_at)) - julianday(created_at)) * 86400.0) AS avg,
                COUNT(*) AS count
         FROM reports
         WHERE guild_id = ? AND COALESCE(claimed_at, resolved_at) IS NOT NULL`,
      )
      .get(this.guildId) as { avg: number | null; count: number }
    return {
      open: open.count,
      unclaimed: unclaimed.count,
      oldestAgeHours,
      firstResponseSeconds: response.count > 0 && response.avg !== null ? Math.round(response.avg) : null,
      firstResponseCount: response.count,
    }
  }

  setReportMessage(id: number, channelId: string, messageId: string): void {
    this.db
      .query('UPDATE reports SET channel_id = ?, message_id = ? WHERE id = ? AND guild_id = ?')
      .run(channelId, messageId, id, this.guildId)
  }

  listOpenReports(): ReportRecord[] {
    const rows = this.db
      .query("SELECT * FROM reports WHERE guild_id = ? AND status IN ('open', 'claimed') ORDER BY created_at ASC")
      .all(this.guildId) as ReportRecord[]
    return rows.map((row) => mapReport(row)).filter((row): row is ReportRecord => Boolean(row))
  }

  reportCounts(): { open: number; handled: number } {
    const row = this.db
      .query(
        `SELECT
           SUM(CASE WHEN status IN ('open', 'claimed') THEN 1 ELSE 0 END) AS open,
           SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END) AS handled
         FROM reports WHERE guild_id = ?`,
      )
      .get(this.guildId) as { open: number | null; handled: number | null }
    return { open: row.open ?? 0, handled: row.handled ?? 0 }
  }

  createAppeal(input: { memberId: string; action: string; reason: string; actionRef?: string }): AppealRecord {
    const result = this.db
      .query(
        'INSERT INTO appeals (guild_id, member_id, action, reason, action_ref, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(this.guildId, input.memberId, input.action, input.reason, input.actionRef?.trim() || null, nowIso())
    return this.db.query('SELECT * FROM appeals WHERE id = ?').get(Number(result.lastInsertRowid)) as AppealRecord
  }

  appeal(id: number): AppealRecord | undefined {
    return mapAppeal(
      this.db.query('SELECT * FROM appeals WHERE id = ? AND guild_id = ?').get(id, this.guildId) as AppealRecord | null,
    )
  }

  resolveAppeal(id: number, reviewerId: string, outcome?: AppealOutcome, note?: string, actionRef?: string): void {
    const validOutcome = outcome === 'upheld' || outcome === 'reduced' || outcome === 'reversed' ? outcome : null
    this.db
      .query(
        `UPDATE appeals
         SET status = 'resolved',
             reviewer_id = ?,
             resolved_at = COALESCE(resolved_at, ?),
             outcome = COALESCE(?, outcome),
             resolution_note = COALESCE(?, resolution_note),
             action_ref = COALESCE(?, action_ref)
         WHERE id = ? AND guild_id = ?`,
      )
      .run(reviewerId, nowIso(), validOutcome, note?.trim() || null, actionRef?.trim() || null, id, this.guildId)
  }

  setAppealMessage(id: number, channelId: string, messageId: string): void {
    this.db
      .query('UPDATE appeals SET channel_id = ?, message_id = ? WHERE id = ? AND guild_id = ?')
      .run(channelId, messageId, id, this.guildId)
  }

  registerHelpThread(input: {
    threadId: string
    channelId: string
    authorId: string
    title: string
    createdAt: string
  }): void {
    this.db
      .query(
        `INSERT INTO help_threads (thread_id, guild_id, channel_id, author_id, title, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO NOTHING`,
      )
      .run(input.threadId, this.guildId, input.channelId, input.authorId, input.title, input.createdAt)
  }

  helpThread(threadId: string): HelpThreadRecord | undefined {
    return (
      (this.db.query('SELECT * FROM help_threads WHERE thread_id = ?').get(threadId) as HelpThreadRecord | null) ??
      undefined
    )
  }

  markHelpSolved(threadId: string): void {
    this.db.query('UPDATE help_threads SET solved_at = ? WHERE thread_id = ?').run(nowIso(), threadId)
  }

  markHelpNudged(threadId: string): void {
    this.db.query('UPDATE help_threads SET nudged_at = ? WHERE thread_id = ?').run(nowIso(), threadId)
  }

  claimHelpThread(threadId: string, userId: string): void {
    this.db
      .query(
        `UPDATE help_threads
         SET claimed_by = COALESCE(claimed_by, ?), claimed_at = COALESCE(claimed_at, ?)
         WHERE thread_id = ? AND guild_id = ?`,
      )
      .run(userId, nowIso(), threadId, this.guildId)
  }

  escalateHelpThread(threadId: string): void {
    this.db
      .query('UPDATE help_threads SET escalated_at = ? WHERE thread_id = ? AND guild_id = ?')
      .run(nowIso(), threadId, this.guildId)
  }

  recordHelpFirstResponse(threadId: string): void {
    this.db
      .query(
        'UPDATE help_threads SET first_response_at = COALESCE(first_response_at, ?) WHERE thread_id = ? AND guild_id = ?',
      )
      .run(nowIso(), threadId, this.guildId)
  }

  helpFirstResponseStats(): { averageSeconds: number | null; count: number } {
    const row = this.db
      .query(
        `SELECT AVG((julianday(first_response_at) - julianday(created_at)) * 86400.0) AS avg, COUNT(*) AS count
         FROM help_threads WHERE guild_id = ? AND first_response_at IS NOT NULL`,
      )
      .get(this.guildId) as { avg: number | null; count: number }
    return {
      averageSeconds: row.count > 0 && row.avg !== null ? Math.round(row.avg) : null,
      count: row.count,
    }
  }

  helpSince(iso: string): HelpThreadRecord[] {
    return this.db
      .query('SELECT * FROM help_threads WHERE guild_id = ? AND created_at >= ?')
      .all(this.guildId, iso) as HelpThreadRecord[]
  }

  createSuggestion(input: { threadId: string; channelId: string; authorId: string; title: string }): void {
    const at = nowIso()
    this.db
      .query(
        `INSERT INTO suggestions (thread_id, guild_id, channel_id, author_id, title, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'idea', ?, ?)
         ON CONFLICT(thread_id) DO NOTHING`,
      )
      .run(input.threadId, this.guildId, input.channelId, input.authorId, input.title, at, at)
  }

  suggestion(threadId: string): SuggestionRecord | undefined {
    return mapSuggestion(
      this.db.query('SELECT * FROM suggestions WHERE thread_id = ?').get(threadId) as SuggestionRecord | null,
    )
  }

  setSuggestionStatus(threadId: string, status: string, note?: string, actorId?: string): void {
    const existing = this.suggestion(threadId)
    const at = nowIso()
    this.db
      .query('UPDATE suggestions SET status = ?, updated_at = ? WHERE thread_id = ? AND guild_id = ?')
      .run(status, at, threadId, this.guildId)
    if (existing && existing.status !== status) {
      this.db
        .query(
          `INSERT INTO suggestion_events (guild_id, thread_id, from_status, to_status, note, actor_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(this.guildId, threadId, existing.status, status, note?.trim() || null, actorId ?? null, at)
    }
  }

  suggestionEvents(threadId: string, limit = 20): SuggestionEventRecord[] {
    return this.db
      .query(
        'SELECT * FROM suggestion_events WHERE thread_id = ? AND guild_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .all(threadId, this.guildId, limit) as SuggestionEventRecord[]
  }

  suggestionEventsSince(iso: string, limit = 200): (SuggestionEventRecord & { title: string | null })[] {
    return this.db
      .query(
        `SELECT e.*, s.title AS title
         FROM suggestion_events e
         LEFT JOIN suggestions s ON s.thread_id = e.thread_id AND s.guild_id = e.guild_id
         WHERE e.guild_id = ? AND e.created_at >= ?
         ORDER BY e.created_at DESC, e.id DESC
         LIMIT ?`,
      )
      .all(this.guildId, iso, Math.max(1, Math.min(1000, limit))) as (SuggestionEventRecord & {
      title: string | null
    })[]
  }

  staleSuggestions(cutoffIso: string): SuggestionRecord[] {
    const rows = this.db
      .query(
        `SELECT * FROM suggestions
         WHERE guild_id = ? AND status IN ('idea', 'planned') AND updated_at < ?
         ORDER BY updated_at ASC`,
      )
      .all(this.guildId, cutoffIso) as SuggestionRecord[]
    return rows.map((row) => mapSuggestion(row)).filter((row): row is SuggestionRecord => Boolean(row))
  }

  openSuggestions(): SuggestionRecord[] {
    const rows = this.db
      .query("SELECT * FROM suggestions WHERE guild_id = ? AND status IN ('idea', 'planned') ORDER BY updated_at DESC")
      .all(this.guildId) as SuggestionRecord[]
    return rows.map((row) => mapSuggestion(row)).filter((row): row is SuggestionRecord => Boolean(row))
  }

  suggestionApproval(threadId: string): SuggestionApprovalRecord | undefined {
    return (
      (this.db
        .query('SELECT * FROM suggestion_approvals WHERE thread_id = ?')
        .get(threadId) as SuggestionApprovalRecord | null) ?? undefined
    )
  }

  requestSuggestionApproval(input: {
    threadId: string
    decisionId?: string
    summary?: string
    score?: string
    rationale?: string
  }): SuggestionApprovalRecord {
    const existing = this.suggestionApproval(input.threadId)
    if (existing) return existing
    const at = nowIso()
    this.db
      .query(
        `INSERT INTO suggestion_approvals
         (thread_id, guild_id, status, decision_id, summary, score, rationale, requested_at)
         VALUES (?, ?, 'pending', ?, ?, ?, ?, ?)`,
      )
      .run(
        input.threadId,
        this.guildId,
        input.decisionId ?? null,
        input.summary ?? null,
        input.score ?? null,
        input.rationale ?? null,
        at,
      )
    return this.suggestionApproval(input.threadId)!
  }

  setSuggestionApprovalMessage(threadId: string, messageId: string): void {
    this.db
      .query('UPDATE suggestion_approvals SET message_id = ? WHERE thread_id = ? AND guild_id = ?')
      .run(messageId, threadId, this.guildId)
  }

  resolveSuggestionApproval(
    threadId: string,
    status: 'approved' | 'rejected',
    resolvedBy: string,
    note?: string,
  ): void {
    this.db
      .query(
        `UPDATE suggestion_approvals
         SET status = ?, resolved_at = ?, resolved_by = ?, note = ?
         WHERE thread_id = ? AND guild_id = ?`,
      )
      .run(status, nowIso(), resolvedBy, note ?? null, threadId, this.guildId)
  }

  suggestionsSince(iso: string): SuggestionRecord[] {
    const rows = this.db
      .query('SELECT * FROM suggestions WHERE guild_id = ? AND created_at >= ?')
      .all(this.guildId, iso) as SuggestionRecord[]
    return rows.map((row) => mapSuggestion(row)).filter((row): row is SuggestionRecord => Boolean(row))
  }

  suggestionCountsSince(iso: string): Record<string, number> {
    const rows = this.db
      .query('SELECT status, COUNT(*) AS count FROM suggestions WHERE guild_id = ? AND created_at >= ? GROUP BY status')
      .all(this.guildId, iso) as { status: string; count: number }[]
    return Object.fromEntries(rows.map((row) => [row.status, row.count]))
  }

  wasAnnounced(source: string, externalId: string): boolean {
    const row = this.db
      .query('SELECT 1 AS found FROM announcements WHERE guild_id = ? AND source = ? AND external_id = ? LIMIT 1')
      .get(this.guildId, source, externalId) as { found: number } | null
    return Boolean(row)
  }

  recordAnnouncement(input: {
    source?: string
    externalId?: string
    kind: string
    title: string
    url?: string
    channelId: string
    messageId: string
  }): void {
    this.db
      .query(
        `INSERT OR IGNORE INTO announcements
           (guild_id, source, external_id, kind, title, url, channel_id, message_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.guildId,
        input.source ?? null,
        input.externalId ?? null,
        input.kind,
        input.title,
        input.url ?? null,
        input.channelId,
        input.messageId,
        nowIso(),
      )
  }

  announcementCount(): number {
    const row = this.db.query('SELECT COUNT(*) AS count FROM announcements WHERE guild_id = ?').get(this.guildId) as {
      count: number
    }
    return row.count
  }

  addJoin(
    memberId: string,
    at = nowIso(),
    attribution?: { inviteCode?: string | null; inviterId?: string | null; channelId?: string | null },
  ): void {
    this.db
      .query(
        'INSERT INTO joins (guild_id, member_id, joined_at, invite_code, inviter_id, channel_id) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        this.guildId,
        memberId,
        at,
        attribution?.inviteCode ?? null,
        attribution?.inviterId ?? null,
        attribution?.channelId ?? null,
      )
  }

  joinAttributionSince(iso: string): JoinAttribution[] {
    return this.db
      .query(
        `SELECT invite_code, inviter_id, channel_id, COUNT(*) AS joins
         FROM joins
         WHERE guild_id = ? AND joined_at >= ?
         GROUP BY invite_code, inviter_id, channel_id
         ORDER BY joins DESC`,
      )
      .all(this.guildId, iso) as JoinAttribution[]
  }

  addAudit(input: {
    actorId: string
    action: string
    targetId?: string | null
    detail?: unknown
    discordMessageId?: string | null
  }): number {
    let detail: string | null = null
    if (input.detail !== undefined && input.detail !== null) {
      detail = typeof input.detail === 'string' ? input.detail : JSON.stringify(input.detail)
      if (detail.length > 1000) detail = detail.slice(0, 997) + '...'
    }
    const result = this.db
      .query(
        `INSERT INTO audit_log (guild_id, actor_id, action, target_id, detail, created_at, discord_message_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.guildId,
        input.actorId,
        input.action.slice(0, 120),
        input.targetId ?? null,
        detail,
        nowIso(),
        input.discordMessageId ?? null,
      )
    if (input.targetId) this.trimAuditForTarget(input.targetId, 500)
    return Number(result.lastInsertRowid)
  }

  private trimAuditForTarget(targetId: string, keep: number): void {
    this.db
      .query(
        `DELETE FROM audit_log
         WHERE guild_id = ? AND target_id = ?
           AND id NOT IN (
             SELECT id FROM audit_log WHERE guild_id = ? AND target_id = ? ORDER BY id DESC LIMIT ?
           )`,
      )
      .run(this.guildId, targetId, this.guildId, targetId, keep)
  }

  setAuditMessage(id: number, messageId: string | null): void {
    this.db
      .query('UPDATE audit_log SET discord_message_id = ? WHERE id = ? AND guild_id = ?')
      .run(messageId, id, this.guildId)
  }

  auditSince(sinceIso: string, options: { action?: string; targetId?: string; limit?: number } = {}): AuditRecord[] {
    const limit = Math.max(1, Math.min(500, options.limit ?? 100))
    const clauses = ['guild_id = ?', 'created_at >= ?']
    const params: (string | number)[] = [this.guildId, sinceIso]
    if (options.action) {
      clauses.push('action = ?')
      params.push(options.action)
    }
    if (options.targetId) {
      clauses.push('target_id = ?')
      params.push(options.targetId)
    }
    params.push(limit)
    return this.db
      .query(`SELECT * FROM audit_log WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...params) as AuditRecord[]
  }

  auditForMember(memberId: string, limit = 50): AuditRecord[] {
    const capped = Math.max(1, Math.min(100, limit))
    return this.db
      .query(
        `SELECT * FROM audit_log
         WHERE guild_id = ? AND (target_id = ? OR actor_id = ?)
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(this.guildId, memberId, memberId, capped) as AuditRecord[]
  }

  pruneAudit(beforeIso: string): void {
    this.db.query('DELETE FROM audit_log WHERE guild_id = ? AND created_at < ?').run(this.guildId, beforeIso)
  }

  recordAutomodEvent(input: {
    ruleName: string
    actionType: string
    channelId?: string | null
    memberId?: string | null
    matchedKeyword?: string | null
  }): number {
    const result = this.db
      .query(
        `INSERT INTO automod_events
           (guild_id, rule_name, action_type, channel_id, member_id, matched_keyword, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.guildId,
        input.ruleName.slice(0, 200),
        input.actionType.slice(0, 60),
        input.channelId ?? null,
        input.memberId ?? null,
        input.matchedKeyword ? input.matchedKeyword.slice(0, 200) : null,
        nowIso(),
      )
    return Number(result.lastInsertRowid)
  }

  automodEvent(id: number): AutomodEventRecord | undefined {
    return (
      (this.db
        .query('SELECT * FROM automod_events WHERE id = ? AND guild_id = ?')
        .get(id, this.guildId) as AutomodEventRecord | null) ?? undefined
    )
  }

  setAutomodMessage(id: number, messageId: string | null): void {
    this.db
      .query('UPDATE automod_events SET channel_message_id = ? WHERE id = ? AND guild_id = ?')
      .run(messageId, id, this.guildId)
  }

  setAutomodVerdict(id: number, verdict: 'false_positive' | 'good_catch', actorId: string): void {
    this.db
      .query(
        `UPDATE automod_events SET verdict = ?, verdict_by = ?, verdict_at = ?
         WHERE id = ? AND guild_id = ? AND verdict IS NULL`,
      )
      .run(verdict, actorId, nowIso(), id, this.guildId)
  }

  automodRuleStats(): AutomodRuleStats[] {
    const rows = this.db
      .query(
        `SELECT rule_name AS ruleName,
                COUNT(*) AS total,
                SUM(CASE WHEN verdict = 'false_positive' THEN 1 ELSE 0 END) AS falsePositives,
                SUM(CASE WHEN verdict = 'good_catch' THEN 1 ELSE 0 END) AS goodCatches
         FROM automod_events WHERE guild_id = ? GROUP BY rule_name ORDER BY total DESC`,
      )
      .all(this.guildId) as AutomodRuleStats[]
    return rows.map((row) => ({
      ruleName: row.ruleName,
      total: row.total,
      falsePositives: row.falsePositives ?? 0,
      goodCatches: row.goodCatches ?? 0,
    }))
  }

  noisyAutomodRules(minSample = 5, ratio = 0.5): AutomodRuleStats[] {
    return this.automodRuleStats().filter((rule) => {
      const judged = rule.falsePositives + rule.goodCatches
      return judged >= minSample && rule.falsePositives / judged >= ratio
    })
  }

  createEvent(input: {
    title: string
    startsAt: string
    durationMinutes: number
    description?: string
    channelKey?: string
    roleKey?: string
    createdBy: string
  }): EventRecord {
    const result = this.db
      .query(
        `INSERT INTO events (guild_id, title, starts_at, duration_minutes, description, channel_key, role_key, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.guildId,
        input.title.slice(0, 200),
        input.startsAt,
        input.durationMinutes,
        input.description?.slice(0, 1000) || null,
        input.channelKey ?? 'events',
        input.roleKey ?? null,
        input.createdBy,
        nowIso(),
      )
    return this.event(Number(result.lastInsertRowid))!
  }

  event(id: number): EventRecord | undefined {
    return (
      (this.db
        .query('SELECT * FROM events WHERE id = ? AND guild_id = ?')
        .get(id, this.guildId) as EventRecord | null) ?? undefined
    )
  }

  listEvents(upcomingOnly = true): EventRecord[] {
    if (upcomingOnly) {
      return this.db
        .query(
          `SELECT * FROM events
           WHERE guild_id = ? AND canceled_at IS NULL AND starts_at >= ?
           ORDER BY starts_at ASC`,
        )
        .all(this.guildId, nowIso()) as EventRecord[]
    }
    return this.db
      .query('SELECT * FROM events WHERE guild_id = ? ORDER BY starts_at ASC')
      .all(this.guildId) as EventRecord[]
  }

  cancelEvent(id: number): boolean {
    const result = this.db
      .query('UPDATE events SET canceled_at = ? WHERE id = ? AND guild_id = ? AND canceled_at IS NULL')
      .run(nowIso(), id, this.guildId)
    return result.changes > 0
  }

  markEventReminded(id: number): void {
    this.db
      .query('UPDATE events SET reminded_at = COALESCE(reminded_at, ?) WHERE id = ? AND guild_id = ?')
      .run(nowIso(), id, this.guildId)
  }

  markEventStarted(id: number): void {
    this.db
      .query('UPDATE events SET started_at = COALESCE(started_at, ?) WHERE id = ? AND guild_id = ?')
      .run(nowIso(), id, this.guildId)
  }

  prune(input: { beforeIso?: string; joinsBeforeIso?: string; dryRun?: boolean }): PruneResult {
    let captured: PruneResult | undefined
    const run = this.db.transaction((): PruneResult => {
      const result: PruneResult = {
        warnings: 0,
        reports: 0,
        appeals: 0,
        helpThreads: 0,
        suggestions: 0,
        suggestionEvents: 0,
        announcements: 0,
        audit: 0,
        automodEvents: 0,
        events: 0,
        joins: 0,
      }
      if (input.beforeIso) {
        const before = input.beforeIso
        result.warnings = this.db
          .query('DELETE FROM warnings WHERE guild_id = ? AND created_at < ?')
          .run(this.guildId, before).changes
        result.reports = this.db
          .query("DELETE FROM reports WHERE guild_id = ? AND status = 'resolved' AND resolved_at < ?")
          .run(this.guildId, before).changes
        result.appeals = this.db
          .query("DELETE FROM appeals WHERE guild_id = ? AND status = 'resolved' AND resolved_at < ?")
          .run(this.guildId, before).changes
        result.helpThreads = this.db
          .query('DELETE FROM help_threads WHERE guild_id = ? AND solved_at IS NOT NULL AND solved_at < ?')
          .run(this.guildId, before).changes
        result.suggestions = this.db
          .query('DELETE FROM suggestions WHERE guild_id = ? AND updated_at < ?')
          .run(this.guildId, before).changes
        result.suggestionEvents = this.db
          .query('DELETE FROM suggestion_events WHERE guild_id = ? AND created_at < ?')
          .run(this.guildId, before).changes
        result.announcements = this.db
          .query('DELETE FROM announcements WHERE guild_id = ? AND created_at < ?')
          .run(this.guildId, before).changes
        result.audit = this.db
          .query('DELETE FROM audit_log WHERE guild_id = ? AND created_at < ?')
          .run(this.guildId, before).changes
        result.automodEvents = this.db
          .query('DELETE FROM automod_events WHERE guild_id = ? AND created_at < ?')
          .run(this.guildId, before).changes
        result.events = this.db
          .query('DELETE FROM events WHERE guild_id = ? AND starts_at < ?')
          .run(this.guildId, before).changes
      }
      if (input.joinsBeforeIso) {
        result.joins = this.db
          .query('DELETE FROM joins WHERE guild_id = ? AND joined_at < ?')
          .run(this.guildId, input.joinsBeforeIso).changes
      }
      if (input.dryRun) {
        captured = result
        throw DRY_RUN_ROLLBACK
      }
      return result
    })
    try {
      return run()
    } catch (error) {
      if (input.dryRun && error instanceof DryRunRollback && captured) return captured
      throw error
    }
  }

  eraseMember(memberId: string, options: { dryRun?: boolean } = {}): EraseResult {
    let captured: EraseResult | undefined
    const run = this.db.transaction((): EraseResult => {
      const result: EraseResult = {
        warnings: 0,
        reports: 0,
        appeals: 0,
        helpThreads: 0,
        suggestions: 0,
        suggestionEvents: 0,
        audit: 0,
        automodEvents: 0,
        joins: 0,
      }
      result.warnings = this.db
        .query('DELETE FROM warnings WHERE guild_id = ? AND target_id = ?')
        .run(this.guildId, memberId).changes
      result.warnings += this.db
        .query('UPDATE warnings SET moderator_id = ? WHERE guild_id = ? AND moderator_id = ?')
        .run('[erased]', this.guildId, memberId).changes
      result.reports = this.db
        .query('DELETE FROM reports WHERE guild_id = ? AND (target_id = ? OR reporter_id = ?)')
        .run(this.guildId, memberId, memberId).changes
      result.appeals = this.db
        .query('DELETE FROM appeals WHERE guild_id = ? AND member_id = ?')
        .run(this.guildId, memberId).changes
      result.helpThreads = this.db
        .query('UPDATE help_threads SET author_id = ? WHERE guild_id = ? AND author_id = ?')
        .run('[erased]', this.guildId, memberId).changes
      result.helpThreads += this.db
        .query('UPDATE help_threads SET claimed_by = NULL WHERE guild_id = ? AND claimed_by = ?')
        .run(this.guildId, memberId).changes
      result.suggestions = this.db
        .query('UPDATE suggestions SET author_id = ? WHERE guild_id = ? AND author_id = ?')
        .run('[erased]', this.guildId, memberId).changes
      result.suggestionEvents = this.db
        .query('UPDATE suggestion_events SET actor_id = ? WHERE guild_id = ? AND actor_id = ?')
        .run('[erased]', this.guildId, memberId).changes
      result.audit = this.db
        .query('DELETE FROM audit_log WHERE guild_id = ? AND (target_id = ? OR actor_id = ?)')
        .run(this.guildId, memberId, memberId).changes
      result.automodEvents = this.db
        .query('DELETE FROM automod_events WHERE guild_id = ? AND member_id = ?')
        .run(this.guildId, memberId).changes
      result.joins = this.db
        .query('DELETE FROM joins WHERE guild_id = ? AND member_id = ?')
        .run(this.guildId, memberId).changes
      if (options.dryRun) {
        captured = result
        throw DRY_RUN_ROLLBACK
      }
      return result
    })
    try {
      return run()
    } catch (error) {
      if (options.dryRun && error instanceof DryRunRollback && captured) return captured
      throw error
    }
  }

  joinsSince(iso: string): number {
    const row = this.db
      .query('SELECT COUNT(*) AS count FROM joins WHERE guild_id = ? AND joined_at >= ?')
      .get(this.guildId, iso) as { count: number }
    return row.count
  }

  recordIssueLink(input: {
    threadId: string
    repo: string
    issueNumber?: number
    issueUrl: string
    title: string
  }): void {
    this.db
      .query(
        `INSERT INTO issue_links (thread_id, guild_id, repo, issue_number, issue_url, title, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           repo = excluded.repo,
           issue_number = excluded.issue_number,
           issue_url = excluded.issue_url,
           title = excluded.title`,
      )
      .run(input.threadId, this.guildId, input.repo, input.issueNumber ?? null, input.issueUrl, input.title, nowIso())
  }

  issueLink(threadId: string): IssueLinkRecord | undefined {
    return (
      (this.db
        .query('SELECT * FROM issue_links WHERE thread_id = ? AND guild_id = ?')
        .get(threadId, this.guildId) as IssueLinkRecord | null) ?? undefined
    )
  }

  stats(days: number, suggestionStaleDays = 30): Stats {
    const iso = new Date(Date.now() - days * 86_400_000).toISOString()
    const reports = this.reportMetrics()
    const help = this.helpSince(iso)
    const helpResponses = this.helpFirstResponseStats()
    const suggestionCutoff = new Date(
      Date.now() - (suggestionStaleDays > 0 ? suggestionStaleDays : 30) * 86_400_000,
    ).toISOString()
    return {
      warnings: this.warningsSince(iso),
      openReports: reports.open,
      handledReports: this.reportCounts().handled,
      helpPosts: help.length,
      helpSolved: help.filter((thread) => thread.solved_at).length,
      suggestions: this.suggestionsSince(iso).length,
      joins: this.joinsSince(iso),
      unclaimedReports: reports.unclaimed,
      oldestReportAgeHours: reports.oldestAgeHours,
      reportFirstResponseSeconds: reports.firstResponseSeconds,
      helpFirstResponseSeconds: helpResponses.averageSeconds,
      helpFirstResponses: helpResponses.count,
      staleSuggestions: this.staleSuggestions(suggestionCutoff).length,
    }
  }
}
