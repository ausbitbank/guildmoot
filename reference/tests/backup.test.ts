import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupDatabase, backupFileName, pruneBackups } from '../src/backup'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'guildwright-backup-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

describe('backup', () => {
  test('names backups with a timestamp', () => {
    expect(backupFileName(new Date('2026-12-09T10:11:12.000Z'))).toBe('guildwright-2026-12-09T10-11-12-000Z.sqlite')
  })

  test('serializes a live database to a file', () => {
    const dir = tempDir()
    const source = join(dir, 'bot.sqlite')
    const db = new Database(source)
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
    db.query('INSERT INTO settings VALUES (?, ?)').run('preset', 'oss-project')
    db.close()

    const target = backupDatabase(source, join(dir, 'backups'), 14, new Date('2026-12-09T10:00:00Z'))
    expect(existsSync(target)).toBe(true)
    expect(statSync(target).size).toBeGreaterThan(0)

    const restored = new Database(target, { readonly: true })
    const row = restored.query('SELECT value FROM settings WHERE key = ?').get('preset') as { value: string }
    expect(row.value).toBe('oss-project')
    restored.close()
  })

  test('prunes older backups', () => {
    const dir = tempDir()
    const now = Date.now()
    for (const [name, offset] of [
      ['guildwright-old.sqlite', 3],
      ['guildwright-mid.sqlite', 2],
      ['guildwright-new.sqlite', 1],
      ['notes.txt', 0],
    ] as const) {
      const path = join(dir, name)
      writeFileSync(path, 'x')
      utimesSync(path, new Date(now - offset * 1000), new Date(now - offset * 1000))
    }
    const removed = pruneBackups(dir, 2)
    expect(removed).toEqual(['guildwright-old.sqlite'])
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true)
  })
})
