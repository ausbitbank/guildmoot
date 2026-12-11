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
}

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
  message_id TEXT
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
  message_id TEXT
);
CREATE TABLE IF NOT EXISTS help_threads (
  thread_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  solved_at TEXT,
  nudged_at TEXT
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
  joined_at TEXT NOT NULL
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
`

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

  private migrate(): void {
    const columns = this.db.query('PRAGMA table_info(appeals)').all() as { name: string }[]
    const names = new Set(columns.map((column) => column.name))
    if (!names.has('channel_id')) this.db.exec('ALTER TABLE appeals ADD COLUMN channel_id TEXT')
    if (!names.has('message_id')) this.db.exec('ALTER TABLE appeals ADD COLUMN message_id TEXT')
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

  warningCount(targetId: string): number {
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
      .query("UPDATE reports SET status = 'claimed', claimed_by = ? WHERE id = ? AND guild_id = ? AND status = 'open'")
      .run(moderatorId, id, this.guildId)
  }

  resolveReport(id: number, moderatorId: string): void {
    this.db
      .query(
        "UPDATE reports SET status = 'resolved', claimed_by = COALESCE(claimed_by, ?), resolved_at = ? WHERE id = ? AND guild_id = ?",
      )
      .run(moderatorId, nowIso(), id, this.guildId)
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

  createAppeal(input: { memberId: string; action: string; reason: string }): AppealRecord {
    const result = this.db
      .query('INSERT INTO appeals (guild_id, member_id, action, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(this.guildId, input.memberId, input.action, input.reason, nowIso())
    return this.db.query('SELECT * FROM appeals WHERE id = ?').get(Number(result.lastInsertRowid)) as AppealRecord
  }

  appeal(id: number): AppealRecord | undefined {
    return mapAppeal(
      this.db.query('SELECT * FROM appeals WHERE id = ? AND guild_id = ?').get(id, this.guildId) as AppealRecord | null,
    )
  }

  resolveAppeal(id: number, reviewerId: string): void {
    this.db
      .query("UPDATE appeals SET status = 'resolved', reviewer_id = ?, resolved_at = ? WHERE id = ? AND guild_id = ?")
      .run(reviewerId, nowIso(), id, this.guildId)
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

  setSuggestionStatus(threadId: string, status: string): void {
    this.db
      .query('UPDATE suggestions SET status = ?, updated_at = ? WHERE thread_id = ? AND guild_id = ?')
      .run(status, nowIso(), threadId, this.guildId)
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

  addJoin(memberId: string, at = nowIso()): void {
    this.db.query('INSERT INTO joins (guild_id, member_id, joined_at) VALUES (?, ?, ?)').run(this.guildId, memberId, at)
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

  stats(days: number): Stats {
    const iso = new Date(Date.now() - days * 86_400_000).toISOString()
    const reports = this.reportCounts()
    const help = this.helpSince(iso)
    return {
      warnings: this.warningsSince(iso),
      openReports: reports.open,
      handledReports: reports.handled,
      helpPosts: help.length,
      helpSolved: help.filter((thread) => thread.solved_at).length,
      suggestions: this.suggestionsSince(iso).length,
      joins: this.joinsSince(iso),
    }
  }
}
