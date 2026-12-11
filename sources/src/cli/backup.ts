import { backupDatabase } from '../backup'

const args = process.argv.slice(2)
const source =
  args.find((value) => value.startsWith('--source='))?.slice('--source='.length) ??
  process.env.SOURCES_DATABASE ??
  './data/sources.sqlite'
const outDir = args.find((value) => value.startsWith('--out='))?.slice('--out='.length) ?? './backups'
const keep = Number.parseInt(args.find((value) => value.startsWith('--keep='))?.slice('--keep='.length) ?? '14', 10)
if (!Number.isInteger(keep) || keep < 1) {
  console.error('--keep must be an integer of at least 1')
  process.exit(1)
}
try {
  const target = backupDatabase(source, outDir, keep)
  console.log(`Backup written: ${target}`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
