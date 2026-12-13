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
  baseline INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (source_id, external_id)
);
CREATE INDEX IF NOT EXISTS items_due ON items (sent_at, dead_at, due_at);
CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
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
    if (!columns.some((column) => column.name === 'baseline')) {
      this.db.exec('ALTER TABLE items ADD COLUMN baseline INTEGER NOT NULL DEFAULT 0')
    }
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

  enqueue(item: Announcement, dueAt: string): boolean {
    const result = this.db
      .query(
        `INSERT OR IGNORE INTO items
           (source_id, external_id, payload, due_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(item.source, item.externalId, JSON.stringify(item), dueAt, new Date().toISOString())
    return result.changes > 0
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
        .run(item.source, item.externalId, JSON.stringify(item), at, at, at)
      count += result.changes
    }
    return count
  }

  clearBaseline(sourceId: string): number {
    const result = this.db.query('DELETE FROM items WHERE source_id = ? AND baseline = 1').run(sourceId)
    this.db.query('DELETE FROM state WHERE key = ?').run(`baseline.${sourceId}`)
    return result.changes
  }

  due(now: string, limit: number): QueuedItem[] {
    const rows = this.db
      .query(
        `SELECT id, payload, attempts, due_at
         FROM items
         WHERE sent_at IS NULL AND dead_at IS NULL AND due_at <= ?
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
  flushDue(limit: number): QueuedItem[] {
    const rows = this.db
      .query(
        `SELECT id, payload, attempts, due_at
         FROM items
         WHERE sent_at IS NULL AND dead_at IS NULL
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

  counts(): QueueCounts {
    const row = this.db
      .query(
        `SELECT
           SUM(CASE WHEN sent_at IS NULL AND dead_at IS NULL THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN sent_at IS NOT NULL AND baseline = 0 THEN 1 ELSE 0 END) AS sent,
           SUM(CASE WHEN dead_at IS NOT NULL THEN 1 ELSE 0 END) AS dead
         FROM items`,
      )
      .get() as { pending: number | null; sent: number | null; dead: number | null }
    return { pending: row.pending ?? 0, sent: row.sent ?? 0, dead: row.dead ?? 0 }
  }
}
