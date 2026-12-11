import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Sources backups deliberately use their own prefix so a shared backup
 * directory can hold bot and sources copies without pruning each other.
 */
export const BACKUP_PREFIX = 'sources-'

export function backupFileName(now = new Date()): string {
  return `${BACKUP_PREFIX}${now.toISOString().replace(/[:.]/g, '-')}.sqlite`
}

export function pruneBackups(dir: string, keep: number): string[] {
  if (keep < 1) return []
  const files = readdirSync(dir)
    .filter((name) => name.startsWith(BACKUP_PREFIX) && name.endsWith('.sqlite'))
    .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at)
  const removed: string[] = []
  for (const file of files.slice(keep)) {
    unlinkSync(join(dir, file.name))
    removed.push(file.name)
  }
  return removed
}

export function backupDatabase(source: string, outDir: string, keep = 14, now = new Date()): string {
  if (!existsSync(source)) throw new Error(`Database not found: ${source}`)
  mkdirSync(outDir, { recursive: true })
  const target = join(outDir, backupFileName(now))
  const db = new Database(resolve(source), { readonly: true })
  try {
    // `serialize()` reads a consistent snapshot that includes committed WAL
    // pages, so it is safe while the service is running.
    writeFileSync(target, db.serialize())
  } finally {
    db.close()
  }
  pruneBackups(outDir, keep)
  return target
}
