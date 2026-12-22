import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Announcement, QueuedItem } from './types'

interface ItemRow {
  id: number
  payload: string
  attempts: number
  due_at: string
}

export interface QueueCounts {
  pending: number
  sent: number
  dead: number
  expired: number
  discarded: number
  oldestPendingAt: string | null
  oldestPendingAgeSeconds: number
}

export interface EnqueueOptions {
  expiresAt?: string
  dedupeGroup?: string
  dedupeKey?: string
  createdAt?: string
}

export interface DeadQueueItem extends QueuedItem {
  deadAt: string
  lastError?: string
}

export interface ListDeadOptions {
  source?: string
  limit?: number
}

export interface RetryDeadOptions {
  ids?: number[]
  source?: string
  limit?: number
  force?: boolean
  now?: Date
}

export type IssueRequestState = 'pending' | 'succeeded' | 'failed'

export interface IssueRequestRecord {
  repo: string
  externalId: string
  state: IssueRequestState
  number?: number
  url?: string
  error?: string
  responseStatus?: number
  createdAt: string
  updatedAt: string
}

export interface ClaimIssueRequestOptions {
  repo: string
  externalId: string
  now?: Date
  staleMs: number
  forceNew?: boolean
}

export type IssueClaimOutcome = 'claimed' | 'reused' | 'fresh-pending' | 'stale-pending'

const MAX_ADMIN_LIMIT = 200

function clampLimit(limit: number | undefined, fallback = 50): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback
  return Math.min(MAX_ADMIN_LIMIT, Math.max(1, Math.floor(limit)))
}

function serializeAnnouncement(item: Announcement): string {
  const { dedupeKey: _dedupeKey, ...payload } = item
  return JSON.stringify(payload)
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  due_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sent_at TEXT,
  dead_at TEXT,
  expires_at TEXT,
  expired_at TEXT,
  discarded_at TEXT,
  dedupe_group TEXT,
  dedupe_key TEXT,
  baseline INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (source_id, external_id)
);
CREATE INDEX IF NOT EXISTS items_due ON items (sent_at, dead_at, due_at);
CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS issue_requests (
  repo TEXT NOT NULL,
  external_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'succeeded', 'failed')),
  issue_number INTEGER,
  issue_url TEXT,
  error TEXT,
  response_status INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repo, external_id)
);
`

export class Store {
  private readonly db: Database

  private constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path, { create: true })
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL;')
  }

  /** Open a store and apply the schema once, explicitly, at startup or in a test. */
  static open(path: string): Store {
    const store = new Store(path)
    store.ensureSchema()
    return store
  }

  private ensureSchema(): void {
    this.db.exec(SCHEMA)
    const columns = this.db.query('PRAGMA table_info(items)').all() as { name: string }[]
    const migrations: [string, string][] = [
      ['baseline', 'ALTER TABLE items ADD COLUMN baseline INTEGER NOT NULL DEFAULT 0'],
      ['expires_at', 'ALTER TABLE items ADD COLUMN expires_at TEXT'],
      ['expired_at', 'ALTER TABLE items ADD COLUMN expired_at TEXT'],
      ['discarded_at', 'ALTER TABLE items ADD COLUMN discarded_at TEXT'],
      ['dedupe_group', 'ALTER TABLE items ADD COLUMN dedupe_group TEXT'],
      ['dedupe_key', 'ALTER TABLE items ADD COLUMN dedupe_key TEXT'],
    ]
    for (const [name, sql] of migrations) {
      if (!columns.some((column) => column.name === name)) this.db.exec(sql)
    }
    this.db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS items_dedupe_group_key
       ON items (dedupe_group, dedupe_key)
       WHERE dedupe_group IS NOT NULL AND dedupe_key IS NOT NULL`,
    )
    // Older baseline rows used sent_at = due_at and never attempted delivery.
    this.db.exec(
      `UPDATE items SET baseline = 1
       WHERE baseline = 0 AND sent_at IS NOT NULL AND due_at = sent_at AND attempts = 0`,
    )
  }

  close(): void {
    this.db.close()
  }

  /**
   * A queue row is data written by this service, but it can still be corrupted
   * by a hand edit, a failed migration or a partial write. Quarantine the row
   * instead of throwing out of the poll/drain loop for every row behind it.
   */
  private payloadFor<T>(row: { id: number; payload: string }): T | null {
    try {
      return JSON.parse(row.payload) as T
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.db
        .query('UPDATE items SET dead_at = ?, last_error = ? WHERE id = ?')
        .run(new Date().toISOString(), `corrupt payload: ${message}`.slice(0, 500), row.id)
      return null
    }
  }

  get(key: string): string | undefined {
    const row = this.db.query('SELECT value FROM state WHERE key = ?').get(key) as { value: string } | null
    return row?.value
  }

  set(key: string, value: string): void {
    this.db
      .query('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  delete(key: string): void {
    this.db.query('DELETE FROM state WHERE key = ?').run(key)
  }

  enqueue(item: Announcement, dueAt: string, options: EnqueueOptions = {}): boolean {
    const dedupeKey = options.dedupeGroup ? (options.dedupeKey ?? item.dedupeKey ?? null) : null
    const dedupeGroup = dedupeKey ? (options.dedupeGroup ?? null) : null
    const result = this.db
      .query(
        `INSERT OR IGNORE INTO items
           (source_id, external_id, payload, due_at, expires_at, dedupe_group, dedupe_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.source,
        item.externalId,
        serializeAnnouncement(item),
        dueAt,
        options.expiresAt ?? null,
        dedupeGroup,
        dedupeKey,
        options.createdAt ?? new Date().toISOString(),
      )
    return result.changes > 0
  }

  hasDedupe(group: string, key: string): boolean {
    const row = this.db
      .query('SELECT 1 AS found FROM items WHERE dedupe_group = ? AND dedupe_key = ? LIMIT 1')
      .get(group, key) as { found: number } | null
    return Boolean(row)
  }

  isBaseline(sourceId: string, externalId: string): boolean {
    const row = this.db
      .query('SELECT baseline FROM items WHERE source_id = ? AND external_id = ?')
      .get(sourceId, externalId) as { baseline: number } | null
    return row?.baseline === 1
  }

  markBaseline(items: Announcement[]): number {
    const at = new Date().toISOString()
    let count = 0
    for (const item of items) {
      const result = this.db
        .query(
          `INSERT OR IGNORE INTO items
             (source_id, external_id, payload, due_at, sent_at, baseline, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`,
        )
        .run(item.source, item.externalId, serializeAnnouncement(item), at, at, at)
      count += result.changes
    }
    return count
  }

  clearBaseline(sourceId: string): number {
    const result = this.db.query('DELETE FROM items WHERE source_id = ? AND baseline = 1').run(sourceId)
    this.db.query('DELETE FROM state WHERE key = ?').run(`baseline.${sourceId}`)
    return result.changes
  }

  /** Mark pending rows past their TTL so selection and delivery never see them. */
  expireDue(now = new Date().toISOString()): number {
    const result = this.db
      .query(
        `UPDATE items SET expired_at = ?, last_error = COALESCE(last_error, 'expired before delivery')
         WHERE sent_at IS NULL AND dead_at IS NULL AND discarded_at IS NULL
           AND expired_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ?`,
      )
      .run(now, now)
    return result.changes
  }

  due(now: string, limit: number): QueuedItem[] {
    this.expireDue(now)
    const rows = this.db
      .query(
        `SELECT id, payload, attempts, due_at
         FROM items
         WHERE sent_at IS NULL AND dead_at IS NULL AND expired_at IS NULL AND discarded_at IS NULL
           AND due_at <= ?
         ORDER BY due_at ASC
         LIMIT ?`,
      )
      .all(now, limit) as ItemRow[]
    const items: QueuedItem[] = []
    for (const row of rows) {
      const payload = this.payloadFor<Announcement>(row)
      if (!payload) continue
      items.push({ ...payload, id: row.id, attempts: row.attempts, dueAt: row.due_at })
    }
    return items
  }

  /** Pending items regardless of their scheduled time; used by an explicit flush. */
  flushDue(limit: number, now = new Date().toISOString()): QueuedItem[] {
    this.expireDue(now)
    const rows = this.db
      .query(
        `SELECT id, payload, attempts, due_at
         FROM items
         WHERE sent_at IS NULL AND dead_at IS NULL AND expired_at IS NULL AND discarded_at IS NULL
         ORDER BY due_at ASC
         LIMIT ?`,
      )
      .all(limit) as ItemRow[]
    const items: QueuedItem[] = []
    for (const row of rows) {
      const payload = this.payloadFor<Announcement>(row)
      if (!payload) continue
      items.push({ ...payload, id: row.id, attempts: row.attempts, dueAt: row.due_at })
    }
    return items
  }

  markSent(id: number, at = new Date().toISOString()): void {
    this.db.query('UPDATE items SET sent_at = ?, last_error = NULL WHERE id = ?').run(at, id)
  }

  markFailed(id: number, error: string, dueAt: string | null): void {
    if (dueAt) {
      this.db
        .query('UPDATE items SET attempts = attempts + 1, last_error = ?, due_at = ? WHERE id = ?')
        .run(error.slice(0, 500), dueAt, id)
    } else {
      this.db
        .query('UPDATE items SET attempts = attempts + 1, last_error = ?, dead_at = ? WHERE id = ?')
        .run(error.slice(0, 500), new Date().toISOString(), id)
    }
  }

  recentSent(since: string, limit = 50): (Announcement & { sentAt: string })[] {
    const rows = this.db
      .query(
        `SELECT id, payload, sent_at
         FROM items
         WHERE sent_at IS NOT NULL AND baseline = 0 AND sent_at >= ?
         ORDER BY sent_at DESC
         LIMIT ?`,
      )
      .all(since, limit) as { id: number; payload: string; sent_at: string }[]
    const items: (Announcement & { sentAt: string })[] = []
    for (const row of rows) {
      const payload = this.payloadFor<Announcement>(row)
      if (!payload) continue
      items.push({ ...payload, sentAt: row.sent_at })
    }
    return items
  }

  /** List dead-letter rows; discarded rows stay stored for dedupe/history. */
  listDead(options: ListDeadOptions = {}): DeadQueueItem[] {
    const limit = clampLimit(options.limit)
    const rows = this.db
      .query(
        `SELECT id, payload, attempts, due_at, dead_at, last_error
         FROM items
         WHERE dead_at IS NOT NULL AND discarded_at IS NULL
           AND (? IS NULL OR source_id = ?)
         ORDER BY dead_at ASC, id ASC
         LIMIT ?`,
      )
      .all(options.source ?? null, options.source ?? null, limit) as (ItemRow & {
      dead_at: string
      last_error: string | null
    })[]
    const items: DeadQueueItem[] = []
    for (const row of rows) {
      const payload = this.payloadFor<Announcement>(row)
      if (!payload) continue
      items.push({
        ...payload,
        id: row.id,
        attempts: row.attempts,
        dueAt: row.due_at,
        deadAt: row.dead_at,
        lastError: row.last_error ?? undefined,
      })
    }
    return items
  }

  /**
   * Reset dead rows to pending with fresh attempts and an immediate due time.
   * Force also revives rows that were discarded from the dead-letter view.
   */
  retryDead(options: RetryDeadOptions = {}): number {
    const now = (options.now ?? new Date()).toISOString()
    let ids: number[]
    if (options.ids) {
      ids = options.ids.filter((id) => Number.isInteger(id) && id > 0).slice(0, MAX_ADMIN_LIMIT)
      if (ids.length === 0) return 0
    } else {
      const limit = clampLimit(options.limit)
      const rows = this.db
        .query(
          `SELECT id FROM items
           WHERE dead_at IS NOT NULL ${options.force ? '' : 'AND discarded_at IS NULL'}
             AND (? IS NULL OR source_id = ?)
           ORDER BY dead_at ASC, id ASC
           LIMIT ?`,
        )
        .all(options.source ?? null, options.source ?? null, limit) as { id: number }[]
      ids = rows.map((row) => row.id)
      if (ids.length === 0) return 0
    }
    const placeholders = ids.map(() => '?').join(', ')
    const result = this.db
      .query(
        `UPDATE items
         SET dead_at = NULL, discarded_at = NULL, expired_at = NULL, expires_at = NULL, attempts = 0,
             last_error = NULL, due_at = ?
         WHERE id IN (${placeholders})
           AND dead_at IS NOT NULL ${options.force ? '' : 'AND discarded_at IS NULL'}`,
      )
      .run(now, ...ids)
    return result.changes
  }

  /** Hide dead rows from the active dead-letter queue without deleting them. */
  discardDead(ids: number[], now = new Date()): number {
    const usable = ids.filter((id) => Number.isInteger(id) && id > 0).slice(0, MAX_ADMIN_LIMIT)
    if (usable.length === 0) return 0
    const placeholders = usable.map(() => '?').join(', ')
    const result = this.db
      .query(
        `UPDATE items SET discarded_at = ?
         WHERE id IN (${placeholders})
           AND dead_at IS NOT NULL AND discarded_at IS NULL`,
      )
      .run(now.toISOString(), ...usable)
    return result.changes
  }

  private issueRow(row: {
    repo: string
    external_id: string
    state: string
    issue_number: number | null
    issue_url: string | null
    error: string | null
    response_status: number | null
    created_at: string
    updated_at: string
  }): IssueRequestRecord {
    return {
      repo: row.repo,
      externalId: row.external_id,
      state: row.state as IssueRequestState,
      number: row.issue_number ?? undefined,
      url: row.issue_url ?? undefined,
      error: row.error ?? undefined,
      responseStatus: row.response_status ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  getIssueRequest(repo: string, externalId: string): IssueRequestRecord | null {
    const row = this.db
      .query(
        `SELECT repo, external_id, state, issue_number, issue_url, error, response_status, created_at, updated_at
         FROM issue_requests WHERE repo = ? AND external_id = ?`,
      )
      .get(repo, externalId) as {
      repo: string
      external_id: string
      state: string
      issue_number: number | null
      issue_url: string | null
      error: string | null
      response_status: number | null
      created_at: string
      updated_at: string
    } | null
    return row ? this.issueRow(row) : null
  }

  claimIssueRequest(options: ClaimIssueRequestOptions): {
    outcome: IssueClaimOutcome
    record: IssueRequestRecord
  } {
    const now = options.now ?? new Date()
    const nowIso = now.toISOString()
    const existing = this.getIssueRequest(options.repo, options.externalId)
    if (!existing) {
      this.db
        .query(
          `INSERT INTO issue_requests
             (repo, external_id, state, created_at, updated_at)
           VALUES (?, ?, 'pending', ?, ?)`,
        )
        .run(options.repo, options.externalId, nowIso, nowIso)
      return {
        outcome: 'claimed',
        record: {
          repo: options.repo,
          externalId: options.externalId,
          state: 'pending',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      }
    }
    if (existing.state === 'succeeded') return { outcome: 'reused', record: existing }
    if (existing.state === 'pending') {
      const updatedMs = Date.parse(existing.updatedAt)
      const fresh = Number.isFinite(updatedMs) && now.getTime() - updatedMs < options.staleMs
      if (fresh) return { outcome: 'fresh-pending', record: existing }
      if (!options.forceNew) return { outcome: 'stale-pending', record: existing }
      this.db
        .query(
          `UPDATE issue_requests
           SET state = 'pending', issue_number = NULL, issue_url = NULL, error = NULL,
               response_status = NULL, updated_at = ?
           WHERE repo = ? AND external_id = ?`,
        )
        .run(nowIso, options.repo, options.externalId)
      return {
        outcome: 'claimed',
        record: { ...existing, state: 'pending', error: undefined, updatedAt: nowIso },
      }
    }
    this.db
      .query(
        `UPDATE issue_requests
         SET state = 'pending', issue_number = NULL, issue_url = NULL, error = NULL,
             response_status = NULL, updated_at = ?
         WHERE repo = ? AND external_id = ?`,
      )
      .run(nowIso, options.repo, options.externalId)
    return {
      outcome: 'claimed',
      record: { ...existing, state: 'pending', number: undefined, url: undefined, error: undefined, updatedAt: nowIso },
    }
  }

  finishIssueRequest(
    repo: string,
    externalId: string,
    result: { ok: boolean; status?: number; number?: number; url?: string; error?: string },
    now = new Date(),
  ): void {
    this.db
      .query(
        `UPDATE issue_requests
         SET state = ?, issue_number = ?, issue_url = ?, error = ?, response_status = ?, updated_at = ?
         WHERE repo = ? AND external_id = ?`,
      )
      .run(
        result.ok ? 'succeeded' : 'failed',
        result.ok ? (result.number ?? null) : null,
        result.ok ? (result.url ?? null) : null,
        result.ok ? null : (result.error ?? 'unknown error').slice(0, 500),
        result.status ?? null,
        now.toISOString(),
        repo,
        externalId,
      )
  }

  /** Last real delivery overall, or for one channel when a key is given. */
  lastSentAt(channelKey?: string): string | undefined {
    const row =
      channelKey === undefined
        ? (this.db.query('SELECT MAX(sent_at) AS at FROM items WHERE sent_at IS NOT NULL AND baseline = 0').get() as {
            at: string | null
          } | null)
        : (this.db
            .query(
              `SELECT MAX(sent_at) AS at FROM items
               WHERE sent_at IS NOT NULL AND baseline = 0
                 AND json_extract(CASE WHEN json_valid(payload) THEN payload ELSE '{}' END, '$.channelKey') = ?`,
            )
            .get(channelKey) as { at: string | null } | null)
    return row?.at ?? undefined
  }

  counts(now = new Date()): QueueCounts {
    this.expireDue(now.toISOString())
    const pendingWhere = 'sent_at IS NULL AND dead_at IS NULL AND expired_at IS NULL AND discarded_at IS NULL'
    const row = this.db
      .query(
        `SELECT
           SUM(CASE WHEN ${pendingWhere} THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN sent_at IS NOT NULL AND baseline = 0 THEN 1 ELSE 0 END) AS sent,
           SUM(CASE WHEN dead_at IS NOT NULL AND discarded_at IS NULL THEN 1 ELSE 0 END) AS dead,
           SUM(CASE WHEN expired_at IS NOT NULL AND sent_at IS NULL AND dead_at IS NULL
                         AND discarded_at IS NULL THEN 1 ELSE 0 END) AS expired,
           SUM(CASE WHEN discarded_at IS NOT NULL THEN 1 ELSE 0 END) AS discarded,
           MIN(CASE WHEN ${pendingWhere} THEN created_at END) AS oldestPendingAt
         FROM items`,
      )
      .get() as {
      pending: number | null
      sent: number | null
      dead: number | null
      expired: number | null
      discarded: number | null
      oldestPendingAt: string | null
    }
    const oldest = row.oldestPendingAt ?? null
    const oldestMs = oldest ? Date.parse(oldest) : Number.NaN
    return {
      pending: row.pending ?? 0,
      sent: row.sent ?? 0,
      dead: row.dead ?? 0,
      expired: row.expired ?? 0,
      discarded: row.discarded ?? 0,
      oldestPendingAt: oldest,
      oldestPendingAgeSeconds:
        Number.isFinite(oldestMs) && oldestMs < now.getTime() ? Math.floor((now.getTime() - oldestMs) / 1000) : 0,
    }
  }
}
