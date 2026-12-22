import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  backupDatabase,
  backupFileName,
  manifestPath,
  pruneBackups,
  restoreCheckBackup,
  sha256File,
  verifyBackup,
} from '../src/backup'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'guildmoot-backup-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

describe('backup', () => {
  test('names backups with a timestamp', () => {
    expect(backupFileName(new Date('2026-12-09T10:11:12.000Z'))).toBe('guildmoot-2026-12-09T10-11-12-000Z.sqlite')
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

  test('verifies integrity and sha256 manifest and detects tampering', () => {
    const dir = tempDir()
    const source = join(dir, 'bot.sqlite')
    const db = new Database(source)
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
    db.close()
    const target = backupDatabase(source, join(dir, 'backups'), 14, new Date('2026-12-09T10:00:00Z'))

    expect(existsSync(manifestPath(target))).toBe(true)
    expect(manifestPath(target).endsWith('.sha256')).toBe(true)
    const verified = verifyBackup(target)
    expect(verified.ok).toBe(true)
    expect(verified.manifest).toBe('match')
    expect(verified.integrity).toEqual(['ok'])
    expect(verified.tables).toEqual(['settings'])

    const originalHash = sha256File(target)
    writeFileSync(target, Buffer.concat([readFileSync(target), Buffer.from('tamper')]))
    const tampered = verifyBackup(target)
    expect(tampered.ok).toBe(false)
    expect(tampered.manifest).toBe('mismatch')
    expect(sha256File(target)).not.toBe(originalHash)
  })

  test('restore-check inspects a copy and never touches the live database', () => {
    const dir = tempDir()
    const source = join(dir, 'bot.sqlite')
    const db = new Database(source)
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
    db.query('INSERT INTO settings VALUES (?, ?)').run('preset', 'before')
    db.close()
    const target = backupDatabase(source, join(dir, 'backups'), 14, new Date('2026-12-09T10:00:00Z'))

    const live = new Database(source)
    live.query('UPDATE settings SET value = ? WHERE key = ?').run('after', 'preset')
    live.close()
    const liveHash = sha256File(source)

    const result = restoreCheckBackup(join(dir, 'backups'))
    expect(result.ok).toBe(true)
    expect(result.latest).toBe(true)
    expect(result.file).toBe(target)
    expect(result.tables).toEqual(['settings'])
    expect(sha256File(source)).toBe(liveHash)
    expect(verifyBackup(target).ok).toBe(true)
  })

  test('does not prune existing backups when a new backup fails', () => {
    const dir = tempDir()
    const source = join(dir, 'bot.sqlite')
    const db = new Database(source)
    db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
    db.close()
    const backups = join(dir, 'backups')
    const first = backupDatabase(source, backups, 1, new Date('2026-12-09T09:00:00Z'))
    expect(() => backupDatabase(join(dir, 'missing.sqlite'), backups, 1)).toThrow(/not found/)
    expect(existsSync(first)).toBe(true)
    expect(existsSync(manifestPath(first))).toBe(true)
  })

  test('prunes older backups', () => {
    const dir = tempDir()
    const now = Date.now()
    for (const [name, offset] of [
      ['guildmoot-old.sqlite', 3],
      ['guildmoot-mid.sqlite', 2],
      ['guildmoot-new.sqlite', 1],
      ['notes.txt', 0],
    ] as const) {
      const path = join(dir, name)
      writeFileSync(path, 'x')
      utimesSync(path, new Date(now - offset * 1000), new Date(now - offset * 1000))
    }
    const removed = pruneBackups(dir, 2)
    expect(removed).toEqual(['guildmoot-old.sqlite'])
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true)
  })
})
