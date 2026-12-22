import { backupDatabase, manifestPath, restoreCheckBackup, sha256File, verifyBackup } from '../backup'

const args = process.argv.slice(2)
function flagValue(flag: string): string | undefined {
  const prefixed = args.find((value) => value.startsWith(`${flag}=`))
  if (prefixed) return prefixed.slice(flag.length + 1)
  const index = args.indexOf(flag)
  if (index >= 0) {
    const next = args[index + 1]
    if (next && !next.startsWith('-')) return next
  }
  return undefined
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

if (args.includes('--verify') || args.some((value) => value.startsWith('--verify='))) {
  const target = flagValue('--verify')
  if (!target) fail('--verify requires a backup file path')
  const result = verifyBackup(target)
  console.log(`Backup: ${result.file}`)
  console.log(`Integrity: ${result.integrity.join(', ') || 'unknown'}`)
  console.log(`Manifest: ${result.manifest}`)
  console.log(`Tables: ${result.tables.join(', ') || 'none'}`)
  if (result.error) console.log(`Error: ${result.error}`)
  if (!result.ok) process.exit(1)
  process.exit(0)
}

if (args.includes('--restore-check')) {
  const outDir = flagValue('--out') ?? './backups'
  const result = restoreCheckBackup(outDir, flagValue('--file'))
  if (!result.file) fail(result.error ?? 'No backup found')
  console.log(`Latest backup: ${result.file}`)
  console.log(`Integrity: ${result.integrity.join(', ') || 'unknown'}`)
  console.log(`Manifest: ${result.manifest}`)
  console.log(`Tables: ${result.tables.join(', ') || 'none'}`)
  if (result.error) console.log(`Error: ${result.error}`)
  if (!result.ok) process.exit(1)
  process.exit(0)
}

const source = flagValue('--source') ?? process.env.SOURCES_DATABASE ?? './data/sources.sqlite'
const outDir = flagValue('--out') ?? './backups'
const keepRaw = flagValue('--keep') ?? '14'
const keep = Number.parseInt(keepRaw, 10)
if (!Number.isInteger(keep) || keep < 1) {
  fail('--keep must be an integer of at least 1')
}
try {
  const target = backupDatabase(source, outDir, keep)
  console.log(`Backup written: ${target}`)
  console.log(`sha256: ${sha256File(target)}`)
  console.log(`Manifest: ${manifestPath(target)}`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
