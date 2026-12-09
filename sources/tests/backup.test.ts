import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupDatabase, backupFileName, pruneBackups } from '../src/backup'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'guildwright-sources-backup-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

describe('sources backup', () => {
  test('names backups with a sources prefix and timestamp', () => {
    expect(backupFileName(new Date('2026-12-09T10:11:12.000Z'))).toBe('sources-2026-12-09T10-11-12-000Z.sqlite')
  })

  test('serializes a live WAL database, including uncheckpointed pages', () => {
    const dir = tempDir()
    const source = join(dir, 'sources.sqlite')
    const db = new Database(source)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT)')
    db.query('INSERT INTO state VALUES (?, ?)').run('baseline.example', '2026-12-09T10:00:00Z')

    // Keep the writer open: the backup must work against a running service.
    const target = backupDatabase(source, join(dir, 'backups'), 14, new Date('2026-12-09T10:00:00Z'))
    expect(existsSync(target)).toBe(true)
    expect(statSync(target).size).toBeGreaterThan(0)

    const restored = new Database(target, { readonly: true })
    const row = restored.query('SELECT value FROM state WHERE key = ?').get('baseline.example') as {
      value: string
    }
    expect(row.value).toBe('2026-12-09T10:00:00Z')
    restored.close()
    db.close()
  })

  test('prunes only older sources backups', () => {
    const dir = tempDir()
    const now = Date.now()
    for (const [name, offset] of [
      ['sources-old.sqlite', 4],
      ['sources-mid.sqlite', 3],
      ['sources-new.sqlite', 2],
      ['guildwright-bot.sqlite', 1],
      ['notes.txt', 0],
    ] as const) {
      const path = join(dir, name)
      writeFileSync(path, 'x')
      utimesSync(path, new Date(now - offset * 1000), new Date(now - offset * 1000))
    }
    expect(pruneBackups(dir, 2)).toEqual(['sources-old.sqlite'])
    expect(existsSync(join(dir, 'guildwright-bot.sqlite'))).toBe(true)
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true)
  })

  test('fails clearly when the database is missing', () => {
    const dir = tempDir()
    expect(() => backupDatabase(join(dir, 'missing.sqlite'), join(dir, 'backups'))).toThrow(
      'Database not found',
    )
  })
})
