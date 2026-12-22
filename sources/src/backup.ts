import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

/**
 * Sources backups deliberately use their own prefix so a shared backup
 * directory can hold bot and sources copies without pruning each other.
 */
export const BACKUP_PREFIX = 'sources-'

export interface BackupVerification {
  ok: boolean
  file: string
  integrity: string[]
  tables: string[]
  manifest: 'match' | 'mismatch' | 'missing'
  error?: string
}

export interface RestoreCheckResult extends BackupVerification {
  latest: boolean
}

export function backupFileName(now = new Date()): string {
  return `${BACKUP_PREFIX}${now.toISOString().replace(/[:.]/g, '-')}.sqlite`
}

export function manifestPath(file: string): string {
  return `${file}.sha256`
}

function integrityRows(path: string): string[] {
  const db = new Database(path, { readonly: true })
  try {
    const rows = db.query('PRAGMA integrity_check').all() as Record<string, unknown>[]
    return rows.map((row) => {
      const value = Object.values(row)[0]
      return typeof value === 'string' ? value : String(value)
    })
  } finally {
    db.close()
  }
}

function tableRows(path: string): string[] {
  const db = new Database(path, { readonly: true })
  try {
    const rows = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name?: unknown }[]
    return rows.map((row) => String(row.name)).filter(Boolean)
  } finally {
    db.close()
  }
}

export function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function writeManifest(target: string): void {
  const manifest = manifestPath(target)
  const temp = `${manifest}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temp, `${sha256File(target)}  ${basename(target)}\n`)
  renameSync(temp, manifest)
}

function readManifestHash(file: string): string | null {
  const manifest = manifestPath(file)
  if (!existsSync(manifest)) return null
  const first = readFileSync(manifest, 'utf8').trim().split(/\s+/)[0]
  return /^[0-9a-f]{64}$/i.test(first) ? first.toLowerCase() : null
}

function manifestStatus(file: string, actualFile = file): 'match' | 'mismatch' | 'missing' {
  const expected = readManifestHash(file)
  if (!expected) return 'missing'
  const actual = sha256File(actualFile)
  return expected === actual ? 'match' : 'mismatch'
}

export function verifyBackup(file: string): BackupVerification {
  const resolved = resolve(file)
  if (!existsSync(resolved)) {
    return {
      ok: false,
      file: resolved,
      integrity: [],
      tables: [],
      manifest: 'missing',
      error: `Backup not found: ${resolved}`,
    }
  }
  let integrity: string[] = []
  let tables: string[] = []
  let error: string | undefined
  try {
    integrity = integrityRows(resolved)
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause)
  }
  try {
    tables = tableRows(resolved)
  } catch (cause) {
    if (!error) error = cause instanceof Error ? cause.message : String(cause)
  }
  let manifest: 'match' | 'mismatch' | 'missing' = 'missing'
  try {
    manifest = manifestStatus(resolved)
  } catch (cause) {
    if (!error) error = cause instanceof Error ? cause.message : String(cause)
  }
  const integrityOk = integrity.length === 1 && integrity[0]!.toLowerCase() === 'ok'
  return {
    ok: integrityOk && manifest === 'match' && !error,
    file: resolved,
    integrity,
    tables,
    manifest,
    ...(error ? { error } : {}),
  }
}

export function latestBackup(dir: string): string | null {
  if (!existsSync(dir)) return null
  const files = readdirSync(dir)
    .filter((name) => name.startsWith(BACKUP_PREFIX) && name.endsWith('.sqlite'))
    .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name))
  return files.length > 0 ? join(dir, files[0]!.name) : null
}

export function restoreCheckBackup(dir: string, explicitFile?: string): RestoreCheckResult {
  const target = explicitFile ? resolve(explicitFile) : latestBackup(resolve(dir))
  if (!target || !existsSync(target)) {
    return {
      ok: false,
      file: target ?? '',
      integrity: [],
      tables: [],
      manifest: 'missing',
      latest: !explicitFile,
      error: target ? `Backup not found: ${target}` : `No backups found in ${resolve(dir)}`,
    }
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'guildmoot-sources-restore-'))
  const tempCopy = join(tempDir, basename(target))
  let integrity: string[] = []
  let tables: string[] = []
  let manifest: 'match' | 'mismatch' | 'missing' = 'missing'
  let error: string | undefined
  try {
    copyFileSync(target, tempCopy)
    try {
      integrity = integrityRows(tempCopy)
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }
    try {
      tables = tableRows(tempCopy)
    } catch (cause) {
      if (!error) error = cause instanceof Error ? cause.message : String(cause)
    }
    try {
      manifest = manifestStatus(target, tempCopy)
    } catch (cause) {
      if (!error) error = cause instanceof Error ? cause.message : String(cause)
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
  const integrityOk = integrity.length === 1 && integrity[0]!.toLowerCase() === 'ok'
  return {
    ok: integrityOk && manifest === 'match' && !error,
    file: target,
    integrity,
    tables,
    manifest,
    latest: !explicitFile,
    ...(error ? { error } : {}),
  }
}

export function pruneBackups(dir: string, keep: number): string[] {
  if (keep < 1) return []
  const files = readdirSync(dir)
    .filter((name) => name.startsWith(BACKUP_PREFIX) && name.endsWith('.sqlite'))
    .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name))
  const removed: string[] = []
  for (const file of files.slice(keep)) {
    const full = join(dir, file.name)
    unlinkSync(full)
    removed.push(file.name)
    const manifest = manifestPath(full)
    if (existsSync(manifest)) unlinkSync(manifest)
  }
  return removed
}

export function backupDatabase(source: string, outDir: string, keep = 14, now = new Date()): string {
  if (!existsSync(source)) throw new Error(`Database not found: ${source}`)
  mkdirSync(outDir, { recursive: true })
  const target = join(outDir, backupFileName(now))
  const temp = `${target}.tmp-${process.pid}-${Date.now()}`
  let db: Database | null = null
  try {
    db = new Database(resolve(source), { readonly: true })
    // `serialize()` reads a consistent snapshot that includes committed WAL
    // pages, so it is safe while the service is running.
    writeFileSync(temp, db.serialize())
    db.close()
    db = null
    const integrity = integrityRows(temp)
    if (!(integrity.length === 1 && integrity[0]!.toLowerCase() === 'ok')) {
      throw new Error(`Backup snapshot failed integrity_check: ${integrity.join('; ') || 'no result'}`)
    }
    renameSync(temp, target)
    writeManifest(target)
  } catch (error) {
    try {
      db?.close()
    } catch {
      // ignore close errors while cleaning up
    }
    if (existsSync(temp)) unlinkSync(temp)
    throw error
  }
  pruneBackups(outDir, keep)
  return target
}
