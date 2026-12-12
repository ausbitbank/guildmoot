import { existsSync } from 'node:fs'
import { isLogLevel, type LogLevel } from './logger'

export interface Config {
  discordToken: string
  guildId: string
  clientId?: string
  presetPath: string
  databasePath: string
  logLevel: LogLevel
  registerCommands: boolean
  moderationEnabled: boolean
  /** Keep existing roles, channel permissions, and ordering during setup. */
  preserveLayout: boolean
  honeypotTimeoutMinutes: number
  joinAlertsEnabled: boolean
  joinBurstThreshold: number
  joinBurstWindowSeconds: number
  helpNudgeEnabled: boolean
  helpNudgeHours: number
  httpEnabled: boolean
  httpHost: string
  httpPort: number
  announceToken?: string
  sourceUrl?: string
  /** Optional control API of the sources bridge (ADR-008 keeps feeds out of the bot). */
  sourcesUrl?: string
  sourcesToken?: string
  /** Extra regexes applied to `/issue` transcripts before they leave Discord. */
  issueRedactPatterns?: string
  /** Fallback repository for `/issue` when the preset does not list any. */
  issueDefaultRepo?: string
  /** Discord user IDs allowed to approve a suggestion build. Empty means the guild owner. */
  ownerIds: string[]
  channelOverrides: Record<string, string>
  roleOverrides: Record<string, string>
}

export class ConfigError extends Error {
  readonly problems: string[]

  constructor(problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

type Env = Record<string, string | undefined>

function defaultPresetPath(): string {
  for (const candidate of ['../presets/oss-project/preset.json', 'presets/oss-project/preset.json']) {
    if (existsSync(candidate)) return candidate
  }
  return '../presets/oss-project/preset.json'
}

export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = []
  const read = (name: string): string | undefined => {
    const value = env[name]?.trim()
    return value ? value : undefined
  }
  const required = (name: string): string => {
    const value = read(name)
    if (!value) problems.push(`${name} is required`)
    return value ?? ''
  }
  const bool = (name: string, fallback: boolean): boolean => {
    const value = read(name)?.toLowerCase()
    if (value === undefined) return fallback
    if (['1', 'true', 'yes', 'on'].includes(value)) return true
    if (['0', 'false', 'no', 'off'].includes(value)) return false
    problems.push(`${name} must be true or false (got "${value}")`)
    return fallback
  }
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const value = read(name)
    if (value === undefined) return fallback
    const parsed = Number.parseInt(value, 10)
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      problems.push(`${name} must be an integer between ${min} and ${max} (got "${value}")`)
      return fallback
    }
    return parsed
  }
  const snowflake = (name: string, value: string | undefined): string | undefined => {
    if (value && !/^\d{15,22}$/.test(value)) problems.push(`${name} does not look like a Discord ID`)
    return value
  }

  const ownerIds = (read('OWNER_DISCORD_IDS') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  for (const id of ownerIds) snowflake('OWNER_DISCORD_IDS', id)

  const channelOverrides: Record<string, string> = {}
  const roleOverrides: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (!value?.trim()) continue
    if (name.startsWith('CHANNEL_')) {
      const key = name.slice('CHANNEL_'.length).toLowerCase().replaceAll('_', '-')
      const id = snowflake(name, value.trim())
      if (id) channelOverrides[key] = id
    } else if (name.startsWith('ROLE_')) {
      const key = name.slice('ROLE_'.length).toLowerCase().replaceAll('_', '-')
      const id = snowflake(name, value.trim())
      if (id) roleOverrides[key] = id
    }
  }

  const logLevel = (read('LOG_LEVEL') ?? 'info').toLowerCase()
  if (!isLogLevel(logLevel)) problems.push(`LOG_LEVEL must be debug, info, warn, or error (got "${logLevel}")`)

  const config: Config = {
    discordToken: required('DISCORD_TOKEN'),
    guildId: required('DISCORD_GUILD_ID'),
    clientId: snowflake('DISCORD_CLIENT_ID', read('DISCORD_CLIENT_ID')),
    presetPath: read('PRESET_PATH') ?? defaultPresetPath(),
    databasePath: read('DATABASE_PATH') ?? './data/guildmoot.sqlite',
    logLevel: (isLogLevel(logLevel) ? logLevel : 'info') as LogLevel,
    registerCommands: bool('REGISTER_COMMANDS', true),
    moderationEnabled: bool('MODERATION_ENABLED', true),
    preserveLayout: bool('SETUP_PRESERVE_LAYOUT', false),
    honeypotTimeoutMinutes: int('HONEYPOT_TIMEOUT_MINUTES', 60, 1, 28 * 24 * 60),
    joinAlertsEnabled: bool('JOIN_ALERTS_ENABLED', false),
    joinBurstThreshold: int('JOIN_BURST_THRESHOLD', 5, 2, 100),
    joinBurstWindowSeconds: int('JOIN_BURST_WINDOW_SECONDS', 60, 10, 3600),
    helpNudgeEnabled: bool('HELP_NUDGE_ENABLED', true),
    helpNudgeHours: int('HELP_NUDGE_HOURS', 24, 1, 24 * 14),
    httpEnabled: bool('HTTP_ENABLED', true),
    httpHost: read('HTTP_HOST') ?? '127.0.0.1',
    httpPort: int('HTTP_PORT', 8790, 1, 65535),
    announceToken: read('ANNOUNCE_TOKEN'),
    sourceUrl: read('SOURCE_URL'),
    sourcesUrl: read('SOURCES_URL'),
    sourcesToken: read('SOURCES_ADMIN_TOKEN'),
    issueRedactPatterns: read('ISSUE_REDACT_PATTERNS'),
    issueDefaultRepo: read('ISSUE_DEFAULT_REPO'),
    ownerIds,
    channelOverrides,
    roleOverrides,
  }

  if (config.guildId && !/^\d{15,22}$/.test(config.guildId)) {
    problems.push('DISCORD_GUILD_ID does not look like a Discord ID')
  }
  if (config.announceToken && config.announceToken.length < 24) {
    problems.push('ANNOUNCE_TOKEN should be at least 24 characters')
  }
  if (config.sourceUrl) {
    try {
      const parsed = new URL(config.sourceUrl)
      if (!['http:', 'https:'].includes(parsed.protocol)) problems.push('SOURCE_URL must use http or https')
    } catch {
      problems.push('SOURCE_URL must be an absolute URL')
    }
  }
  if (config.sourcesUrl) {
    try {
      const parsed = new URL(config.sourcesUrl)
      if (!['http:', 'https:'].includes(parsed.protocol)) problems.push('SOURCES_URL must use http or https')
    } catch {
      problems.push('SOURCES_URL must be an absolute URL')
    }
    if (!config.sourcesToken) {
      problems.push('SOURCES_ADMIN_TOKEN is required when SOURCES_URL is set')
    } else if (config.sourcesToken.length < 24) {
      problems.push('SOURCES_ADMIN_TOKEN should be at least 24 characters')
    }
  }
  if (config.issueDefaultRepo && !/^[\w.-]+\/[\w.-]+$/.test(config.issueDefaultRepo)) {
    problems.push('ISSUE_DEFAULT_REPO must look like owner/name')
  }
  if (problems.length > 0) throw new ConfigError(problems)
  return config
}
