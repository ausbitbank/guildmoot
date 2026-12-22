import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { Client, GatewayIntentBits } from 'discord.js'
import { loadConfig } from '../config'
import { auditGuild, buildDoctorReport, printChecks, type Check, type CheckStatus, type DoctorReport } from '../doctor'
import { Logger } from '../logger'
import { loadPreset, type LoadedPreset } from '../preset'
import { SetupService, type SetupResult } from '../setup'
import { Store } from '../store'
import { placeholdersIn } from '../util/text'

type Env = Record<string, string | undefined>

function check(id: string, name: string, status: CheckStatus, detail: string, fix = ''): Check {
  return {
    id,
    name,
    ok: status !== 'fail',
    status,
    detail,
    fix: status === 'pass' ? '' : fix,
  }
}

function defaultPresetPath(cwd: string): string {
  for (const candidate of ['../presets/oss-project/preset.json', 'presets/oss-project/preset.json']) {
    if (existsSync(resolve(cwd, candidate))) return resolve(cwd, candidate)
  }
  return resolve(cwd, '../presets/oss-project/preset.json')
}

function maskValue(value: string): string {
  if (value.length <= 8) return `${value.slice(0, 2)}…`
  return `${value.slice(0, 4)}…${value.slice(-2)}`
}

const PRIVACY_PATTERNS: { kind: string; regex: RegExp }[] = [
  { kind: 'discord-invite', regex: /(?:discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]{2,}/gi },
  { kind: 'discord-webhook', regex: /https:\/\/discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/gi },
  { kind: 'bot-token', regex: /\b(?:Bot|Bearer)\s+[A-Za-z0-9._~+/=-]{20,}/g },
  { kind: 'private-key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'discord-snowflake', regex: /(?<!\d)\d{17,20}(?!\d)/g },
]

function privacyFindings(text: string): { kind: string; preview: string }[] {
  const findings: { kind: string; preview: string }[] = []
  for (const pattern of PRIVACY_PATTERNS) {
    pattern.regex.lastIndex = 0
    for (const match of text.matchAll(pattern.regex)) {
      findings.push({ kind: pattern.kind, preview: maskValue(match[0]) })
    }
  }
  return findings
}

function writableDataDir(databasePath: string, cwd: string): { ok: boolean; detail: string } {
  if (databasePath === ':memory:') return { ok: true, detail: 'in-memory database' }
  const resolved = resolve(cwd, databasePath)
  let target = dirname(resolved)
  if (existsSync(target)) {
    let stat
    try {
      stat = statSync(target)
    } catch (error) {
      return { ok: false, detail: `cannot stat ${target}: ${String(error)}` }
    }
    if (!stat.isDirectory()) return { ok: false, detail: `${target} is not a directory` }
    try {
      accessSync(target, constants.W_OK)
      return { ok: true, detail: `${target} is writable` }
    } catch {
      return { ok: false, detail: `${target} is not writable` }
    }
  }
  let ancestor = dirname(target)
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) ancestor = dirname(ancestor)
  try {
    const stat = statSync(ancestor)
    if (!stat.isDirectory()) return { ok: false, detail: `${ancestor} is not a directory` }
    return { ok: true, detail: `${target} will be created under writable ${ancestor}` }
  } catch (error) {
    return { ok: false, detail: `cannot inspect ${ancestor}: ${String(error)}` }
  }
}

async function portStatus(port: number, host: string): Promise<{ ok: boolean; detail: string }> {
  const { promise, resolve: resolveStatus } = Promise.withResolvers<{ ok: boolean; detail: string }>()
  const server = createServer()
  let settled = false
  const finish = (result: { ok: boolean; detail: string }): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    server.close()
    resolveStatus(result)
  }
  const timer = setTimeout(() => finish({ ok: true, detail: `port ${port} on ${host} appears free` }), 250)
  server.once('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      finish({ ok: false, detail: `port ${port} on ${host} is already in use` })
    } else if (error.code === 'EACCES') {
      finish({ ok: false, detail: `port ${port} on ${host} cannot be bound (permission denied)` })
    } else {
      finish({ ok: true, detail: `could not probe ${host}:${port} (${error.code ?? error.message})` })
    }
  })
  server.once('listening', () => finish({ ok: true, detail: `port ${port} on ${host} is free` }))
  server.listen({ port, host, exclusive: true })
  return promise
}

export async function localChecks(env: Env = process.env, cwd = process.cwd()): Promise<Check[]> {
  const checks: Check[] = []
  const rawPresetPath = env.PRESET_PATH?.trim()
  const presetPath = rawPresetPath ? resolve(cwd, rawPresetPath) : defaultPresetPath(cwd)
  let loaded: LoadedPreset | null = null
  try {
    loaded = loadPreset(presetPath)
    checks.push(check('preset', 'Preset', 'pass', `${loaded.preset.id} (${loaded.preset.name})`))
  } catch (error) {
    checks.push(
      check(
        'preset',
        'Preset',
        'fail',
        error instanceof Error ? error.message.replace(/\n+/g, ' ') : String(error),
        'Fix the preset file and rerun --local.',
      ),
    )
  }

  if (loaded) {
    const placeholders = new Set<string>()
    for (const content of loaded.copy.values()) for (const name of placeholdersIn(content)) placeholders.add(name)
    if (placeholders.size === 0) {
      checks.push(check('copy:placeholders', 'Copy placeholders', 'pass', 'none'))
    } else {
      checks.push(
        check(
          'copy:placeholders',
          'Copy placeholders',
          'warn',
          [...placeholders].map((value) => `[${value}]`).join(', '),
          'Replace the bracketed placeholders in the preset copy before announcing a live server.',
        ),
      )
    }
  }

  const envPath = resolve(cwd, '.env')
  if (!existsSync(envPath)) {
    checks.push(check('privacy:env-file', 'Privacy: .env file', 'pass', '.env not present'))
  } else {
    let mode = 0
    try {
      mode = statSync(envPath).mode & 0o777
    } catch (error) {
      checks.push(
        check(
          'privacy:env-file',
          'Privacy: .env file',
          'fail',
          `cannot stat .env: ${String(error)}`,
          'Ensure .env is readable.',
        ),
      )
    }
    if (mode !== 0) {
      const loose = (mode & 0o077) !== 0
      checks.push(
        check(
          'privacy:env-file',
          'Privacy: .env file',
          loose ? 'fail' : 'pass',
          loose
            ? `.env is readable by other users (mode ${mode.toString(8)})`
            : `.env permissions are owner-only (${mode.toString(8)})`,
          'Run chmod 600 .env so local secrets are not readable by other users.',
        ),
      )
      try {
        const findings = privacyFindings(readFileSync(envPath, 'utf8'))
        if (findings.some((finding) => finding.kind === 'discord-invite' || finding.kind === 'discord-webhook')) {
          checks.push(
            check(
              'privacy:env-secrets',
              'Privacy: .env contents',
              'fail',
              'found an invite or webhook URL in .env',
              'Remove live invite/webhook values from .env and use environment-specific configuration.',
            ),
          )
        } else {
          checks.push(check('privacy:env-secrets', 'Privacy: .env contents', 'pass', 'no invites or webhooks'))
        }
      } catch (error) {
        checks.push(
          check(
            'privacy:env-secrets',
            'Privacy: .env contents',
            'fail',
            `cannot read .env: ${String(error)}`,
            'Ensure .env is readable by the bot user.',
          ),
        )
      }
    }
  }

  if (loaded) {
    const findings = privacyFindings([...loaded.copy.values()].join('\n'))
    if (findings.length === 0) {
      checks.push(check('privacy:preset-copy', 'Privacy: preset copy', 'pass', 'no real IDs, invites, or secrets'))
    } else {
      checks.push(
        check(
          'privacy:preset-copy',
          'Privacy: preset copy',
          'fail',
          findings.map((finding) => `${finding.kind} (${finding.preview})`).join(', '),
          'Replace real Discord IDs, invites, webhooks, and secrets in the preset copy with [PLACEHOLDERS].',
        ),
      )
    }
  }

  const databasePath = env.DATABASE_PATH?.trim() || './data/guildmoot.sqlite'
  const dataDir = writableDataDir(databasePath, cwd)
  checks.push(
    check(
      'data-dir',
      'Data directory',
      dataDir.ok ? 'pass' : 'fail',
      dataDir.detail,
      'Point DATABASE_PATH at a writable directory for the bot user.',
    ),
  )

  const rawPort = env.HTTP_PORT?.trim()
  const parsedPort = rawPort && /^\d+$/.test(rawPort) ? Number.parseInt(rawPort, 10) : rawPort ? Number.NaN : 8790
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    checks.push(
      check(
        'port',
        'HTTP port',
        'fail',
        `HTTP_PORT must be an integer between 1 and 65535 (got "${rawPort ?? ''}")`,
        'Set HTTP_PORT to a free port between 1 and 65535.',
      ),
    )
  } else {
    const disabled = ['0', 'false', 'no', 'off'].includes((env.HTTP_ENABLED ?? '').trim().toLowerCase())
    if (disabled) {
      checks.push(check('port', 'HTTP port', 'pass', `HTTP disabled; configured port ${parsedPort}`))
    } else {
      const host = env.HTTP_HOST?.trim() || '127.0.0.1'
      const status = await portStatus(parsedPort, host)
      checks.push(
        check(
          'port',
          'HTTP port',
          status.ok ? 'pass' : 'fail',
          status.detail,
          'Stop the process using the port or set HTTP_PORT to a free port.',
        ),
      )
    }
  }

  const token = env.DISCORD_TOKEN?.trim()
  if (!token) {
    checks.push(
      check(
        'env:token',
        'Discord token',
        'warn',
        'DISCORD_TOKEN is not set; offline checks can run without it, but live setup needs it',
        'Set DISCORD_TOKEN in the environment or a chmod 600 .env file.',
      ),
    )
  } else if (/^\[.*\]$/.test(token)) {
    checks.push(
      check(
        'env:token',
        'Discord token',
        'fail',
        'DISCORD_TOKEN is still a placeholder',
        'Replace the placeholder with a real bot token in the environment or .env.',
      ),
    )
  } else {
    checks.push(check('env:token', 'Discord token', 'pass', 'configured'))
  }
  const guildId = env.DISCORD_GUILD_ID?.trim()
  if (!guildId) {
    checks.push(
      check(
        'env:guild-id',
        'Discord guild ID',
        'warn',
        'DISCORD_GUILD_ID is not set; offline checks can run without it, but live setup needs it',
        'Set DISCORD_GUILD_ID to the numeric guild ID.',
      ),
    )
  } else if (!/^\d{15,22}$/.test(guildId)) {
    checks.push(
      check(
        'env:guild-id',
        'Discord guild ID',
        'fail',
        'DISCORD_GUILD_ID does not look like a Discord ID',
        'Set DISCORD_GUILD_ID to the numeric guild ID.',
      ),
    )
  } else {
    checks.push(check('env:guild-id', 'Discord guild ID', 'pass', 'configured'))
  }

  return checks
}

function printSetupResult(result: SetupResult, dryRun: boolean): void {
  console.log(dryRun ? 'Dry run complete (no Discord changes applied).' : '')
  console.log('')
  console.log(`${dryRun ? 'Created (planned)' : 'Created'} (${result.created.length}):`)
  for (const item of result.created) console.log(`  + ${item}`)
  console.log(`Updated (${result.updated.length}):`)
  for (const item of result.updated) console.log(`  ~ ${item}`)
  console.log(`Reused (${result.reused.length}):`)
  for (const item of result.reused) console.log(`  = ${item}`)
  if (result.failed.length > 0) {
    console.log(`Failed (${result.failed.length}):`)
    for (const item of result.failed) console.log(`  x ${item.entity}: ${item.error}`)
  }
  if (result.warnings.length > 0) {
    console.log(`Warnings (${result.warnings.length}):`)
    for (const warning of result.warnings) console.log(`  ! ${warning}`)
  }
  console.log(`AutoMod (${result.autoModRules.length}):`)
  for (const rule of result.autoModRules) console.log(`  · ${rule}`)
  console.log(`Role menus: ${Object.values(result.roleMenuMessageIds).join(', ') || 'none'}`)
}

function setupReport(result: SetupResult): DoctorReport {
  return {
    ok: result.failed.length === 0,
    checks: [],
    created: result.created,
    reused: result.reused,
    updated: result.updated,
    failed: result.failed,
    warnings: result.warnings,
  }
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2))
  const json = args.has('--json')
  const local = args.has('--local')

  if (local) {
    const checks = await localChecks()
    const report = buildDoctorReport(checks)
    if (json) {
      console.log(JSON.stringify(report))
    } else {
      printChecks(checks)
      for (const warning of report.warnings) console.log(`  ! ${warning}`)
    }
    if (!report.ok) process.exitCode = 1
    return
  }

  const config = loadConfig()
  const log = new Logger(json ? 'error' : config.logLevel)
  const loaded = loadPreset(config.presetPath)
  const store = Store.open(config.databasePath, config.guildId)
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildMessages],
  })

  try {
    await client.login(config.discordToken)
    const guild = await client.guilds.fetch(config.guildId).catch(() => null)
    if (!guild) throw new Error(`Guild ${config.guildId} is not available to this bot.`)

    if (args.has('--check')) {
      const checks = await auditGuild(guild, loaded, config, store)
      const report = buildDoctorReport(checks)
      if (json) {
        console.log(JSON.stringify(report))
      } else {
        printChecks(checks)
      }
      if (!report.ok) process.exitCode = 1
      return
    }

    const dryRun = args.has('--dry-run')
    const setup = new SetupService(client, config, loaded, store, log)
    const result = await setup.setupGuild(guild, { dryRun })
    const report = setupReport(result)
    if (json) {
      console.log(JSON.stringify(report))
    } else {
      printSetupResult(result, dryRun)
    }
    if (!report.ok) process.exitCode = 1
  } finally {
    await client.destroy().catch(() => null)
    store.close()
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    if (process.env.LOG_LEVEL === 'debug' && error instanceof Error && error.stack) {
      console.error(error.stack)
    } else {
      console.error(error instanceof Error ? error.message : error)
    }
    process.exit(1)
  })
}
