import { existsSync } from 'node:fs'
import { Store, type EraseResult, type PruneResult } from '../store'

export interface PruneCliResult {
  exitCode: number
  output: string[]
  error?: string
}

interface ParsedArgs {
  olderThan?: string
  joinsOlderThan?: string
  member?: string
  dryRun: boolean
}

/** Accept an ISO date or a relative duration such as 30d / 12h. */
export function parseCutoff(raw: string, flag: string, now = Date.now()): string {
  const relative = /^(\d+)([dh])$/.exec(raw.trim())
  let timestamp: number
  if (relative) {
    const amount = Number.parseInt(relative[1]!, 10)
    const unit = relative[2] === 'd' ? 86_400_000 : 3_600_000
    if (!Number.isInteger(amount) || amount <= 0) throw new Error(`${flag} must be a positive duration`)
    timestamp = now - amount * unit
  } else {
    timestamp = Date.parse(raw)
    if (!Number.isFinite(timestamp)) {
      throw new Error(`${flag} must be an ISO date or a relative value like 30d or 12h`)
    }
  }
  if (timestamp >= now) throw new Error(`${flag} must point to a time in the past`)
  return new Date(timestamp).toISOString()
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { dryRun: true }
  let sawDryRun = false
  let sawYes = false
  const takeValue = (flag: string, index: number): { value: string; next: number } => {
    const current = args[index]!
    const equals = current.indexOf('=')
    if (equals >= 0) return { value: current.slice(equals + 1), next: index }
    const value = args[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`)
    return { value, next: index + 1 }
  }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === '--dry-run') {
      sawDryRun = true
    } else if (arg === '--yes') {
      sawYes = true
    } else if (arg === '--older-than' || arg.startsWith('--older-than=')) {
      const taken = takeValue('--older-than', index)
      parsed.olderThan = taken.value
      index = taken.next
    } else if (arg === '--joins-older-than' || arg.startsWith('--joins-older-than=')) {
      const taken = takeValue('--joins-older-than', index)
      parsed.joinsOlderThan = taken.value
      index = taken.next
    } else if (arg === '--member' || arg.startsWith('--member=')) {
      const taken = takeValue('--member', index)
      parsed.member = taken.value
      index = taken.next
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (sawDryRun && sawYes) throw new Error('--dry-run and --yes are mutually exclusive')
  if (sawYes) parsed.dryRun = false
  return parsed
}

function countLines(title: string, counts: object): string[] {
  return [title, ...Object.entries(counts).map(([key, count]) => `  ${key}: ${count}`)]
}

function runPrune(args: ParsedArgs, env: Record<string, string | undefined>, now: number): PruneCliResult {
  if (!args.olderThan && !args.joinsOlderThan && !args.member) {
    throw new Error('Specify --older-than, --joins-older-than, or --member (use --yes to apply changes)')
  }
  if (args.member && (args.olderThan || args.joinsOlderThan)) {
    throw new Error('Use --member on its own, or date cutoffs on their own')
  }
  const databasePath = env.DATABASE_PATH?.trim() || './data/guildmoot.sqlite'
  const guildId = env.DISCORD_GUILD_ID?.trim()
  if (!guildId || !/^\d{15,22}$/.test(guildId)) {
    throw new Error('DISCORD_GUILD_ID must be set to the guild ID (15-22 digits)')
  }
  if (databasePath !== ':memory:' && !existsSync(databasePath)) {
    throw new Error(`Database file not found: ${databasePath}`)
  }
  const beforeIso = args.olderThan ? parseCutoff(args.olderThan, '--older-than', now) : undefined
  const joinsBeforeIso = args.joinsOlderThan ? parseCutoff(args.joinsOlderThan, '--joins-older-than', now) : undefined
  let memberId: string | undefined
  if (args.member) {
    if (!/^\d{15,22}$/.test(args.member)) throw new Error('--member must be a Discord member ID (15-22 digits)')
    memberId = args.member
  }

  const store = Store.open(databasePath, guildId)
  try {
    const mode = args.dryRun ? 'dry-run (no changes applied)' : 'execute'
    const output = [`Mode: ${mode}`, `Database: ${databasePath}`]
    if (memberId) {
      const result: EraseResult = store.eraseMember(memberId, { dryRun: args.dryRun })
      output.push('Member: <masked>')
      output.push(...countLines('Rows affected:', result))
    } else {
      if (beforeIso) output.push(`Older than: ${beforeIso}`)
      if (joinsBeforeIso) output.push(`Joins older than: ${joinsBeforeIso}`)
      const result: PruneResult = store.prune({ beforeIso, joinsBeforeIso, dryRun: args.dryRun })
      output.push(...countLines('Rows affected:', result))
    }
    if (args.dryRun) output.push('Dry run only. Re-run with --yes to apply.')
    return { exitCode: 0, output }
  } finally {
    store.close()
  }
}

export function runPruneCli(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  now = Date.now(),
): PruneCliResult {
  try {
    const parsed = parseArgs(args)
    return runPrune(parsed, env, now)
  } catch (error) {
    return { exitCode: 1, output: [], error: error instanceof Error ? error.message : String(error) }
  }
}

if (import.meta.main) {
  const result = runPruneCli(process.argv.slice(2))
  for (const line of result.output) console.log(line)
  if (result.error) console.error(result.error)
  process.exit(result.exitCode)
}
