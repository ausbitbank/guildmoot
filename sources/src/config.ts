import { validateCron, validateTimezone } from './schedule'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AnnouncementKind, DigestConfig, DigestSection, Source, SourcesConfig } from './types'

export class ConfigError extends Error {
  readonly problems: string[]

  constructor(problems: string[]) {
    super(`Invalid sources configuration:\n- ${problems.join('\n- ')}`)
    this.name = 'ConfigError'
    this.problems = problems
  }
}

type Env = Record<string, string | undefined>

const KINDS = new Set<AnnouncementKind>(['announcement', 'release', 'event', 'digest'])
const GITHUB_EVENTS = new Set(['release', 'commit', 'issue', 'pull'])
const SOURCE_TYPES = new Set(['rss', 'github', 'x', 'webhook', 'hive', 'github-ci', 'github-webhook'])
const HIVE_TYPES = new Set(['devlog', 'tour', 'release', 'post'])

function substitute(value: unknown, env: Env): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, name: string) => env[name] ?? '')
  }
  if (Array.isArray(value)) return value.map((item) => substitute(item, env))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, env)]))
  }
  return value
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertUrl(problems: string[], name: string, value: unknown): void {
  if (typeof value !== 'string' || !value.trim()) {
    problems.push(`${name} is required`)
    return
  }
  try {
    const parsed = new URL(value)
    if (!['http:', 'https:'].includes(parsed.protocol)) problems.push(`${name} must use http or https`)
  } catch {
    problems.push(`${name} must be an absolute URL`)
  }
}

function int(value: unknown, name: string, problems: string[], fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    problems.push(`${name} must be an integer between ${min} and ${max}`)
    return fallback
  }
  return value
}

function optionalInt(value: unknown, name: string, problems: string[], min: number, max: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    problems.push(`${name} must be an integer between ${min} and ${max}`)
    return undefined
  }
  return value
}

function validateIgnoredActors(entry: Record<string, unknown>, pathName: string, problems: string[]): void {
  if (
    entry.ignoredActors !== undefined &&
    (!Array.isArray(entry.ignoredActors) ||
      entry.ignoredActors.some((actor: unknown) => typeof actor !== 'string' || !actor.trim() || actor.length > 60))
  ) {
    problems.push(`${pathName}.ignoredActors must be an array of GitHub logins`)
  }
}

function validateDedupeGroup(entry: Record<string, unknown>, pathName: string, problems: string[]): void {
  if (entry.dedupeGroup !== undefined && !/^[a-z0-9-]{1,40}$/.test(String(entry.dedupeGroup))) {
    problems.push(`${pathName}.dedupeGroup must be lowercase kebab-case`)
  }
}

function validateSourceEntry(
  entry: Record<string, unknown>,
  pathName: string,
  type: string,
  problems: string[],
  paths: Set<string>,
  env: Env,
): void {
  if (entry.channelKey !== undefined && !/^[a-z0-9-]+$/.test(String(entry.channelKey))) {
    problems.push(`${pathName}.channelKey must be lowercase kebab-case`)
  }
  if (entry.roleKey !== undefined && !/^[a-z0-9-]+$/.test(String(entry.roleKey))) {
    problems.push(`${pathName}.roleKey must be lowercase kebab-case`)
  }
  if (entry.kind !== undefined && !KINDS.has(entry.kind as AnnouncementKind)) {
    problems.push(`${pathName}.kind must be announcement, release, event, or digest`)
  }
  if (entry.native !== undefined && typeof entry.native !== 'boolean') {
    problems.push(`${pathName}.native must be a boolean`)
  }
  optionalInt(entry.pollSeconds, `${pathName}.pollSeconds`, problems, 30, 86_400)
  optionalInt(entry.ttlSeconds, `${pathName}.ttlSeconds`, problems, 1, 31_536_000)

  if (type === 'rss') {
    assertUrl(problems, `${pathName}.url`, entry.url)
    if (entry.include !== undefined && typeof entry.include !== 'string')
      problems.push(`${pathName}.include must be a regex string`)
    if (entry.exclude !== undefined && typeof entry.exclude !== 'string')
      problems.push(`${pathName}.exclude must be a regex string`)
    for (const field of ['include', 'exclude'] as const) {
      if (typeof entry[field] === 'string') {
        try {
          new RegExp(entry[field] as string)
        } catch {
          problems.push(`${pathName}.${field} is not a valid regular expression`)
        }
      }
    }
  }

  if (type === 'github') {
    if (typeof entry.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(entry.repo)) {
      problems.push(`${pathName}.repo must look like owner/name`)
    }
    if (!Array.isArray(entry.events) || entry.events.length === 0) {
      problems.push(`${pathName}.events must be a non-empty array`)
    } else {
      for (const event of entry.events) {
        if (!GITHUB_EVENTS.has(String(event))) problems.push(`${pathName}.events contains "${event}"`)
      }
    }
    if (entry.branch !== undefined && typeof entry.branch !== 'string')
      problems.push(`${pathName}.branch must be a string`)
    if (entry.labels !== undefined && !Array.isArray(entry.labels)) problems.push(`${pathName}.labels must be an array`)
    if (entry.groupCommits !== undefined && typeof entry.groupCommits !== 'boolean') {
      problems.push(`${pathName}.groupCommits must be a boolean`)
    }
    validateIgnoredActors(entry, pathName, problems)
    validateDedupeGroup(entry, pathName, problems)
  }

  if (type === 'x') {
    if (typeof entry.screenName !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(entry.screenName)) {
      problems.push(`${pathName}.screenName must be a valid X handle without @`)
    }
    if (entry.url !== undefined) assertUrl(problems, `${pathName}.url`, entry.url)
    if (entry.limit !== undefined) int(entry.limit, `${pathName}.limit`, problems, 10, 1, 50)
    if (entry.replies !== undefined && typeof entry.replies !== 'boolean') {
      problems.push(`${pathName}.replies must be a boolean`)
    }
  }

  if (type === 'webhook') {
    if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
      problems.push(`${pathName}.path must start with /`)
    } else if (paths.has(entry.path)) {
      problems.push(`${pathName}.path duplicates "${entry.path}"`)
    } else {
      paths.add(entry.path)
    }
    if (typeof entry.tokenEnv !== 'string' || !entry.tokenEnv) {
      problems.push(`${pathName}.tokenEnv is required so the webhook is authenticated`)
    } else if (!env[entry.tokenEnv]) {
      problems.push(`${pathName}.tokenEnv "${entry.tokenEnv}" is empty`)
    }
  }

  if (type === 'github-webhook') {
    if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
      problems.push(`${pathName}.path must start with /`)
    } else if (paths.has(entry.path)) {
      problems.push(`${pathName}.path duplicates "${entry.path}"`)
    } else {
      paths.add(entry.path)
    }
    if (typeof entry.secretEnv !== 'string' || !entry.secretEnv) {
      problems.push(`${pathName}.secretEnv is required so the signature can be verified`)
    } else if (!env[entry.secretEnv]) {
      problems.push(`${pathName}.secretEnv "${entry.secretEnv}" is empty`)
    }
    if (entry.repo !== undefined && (typeof entry.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(entry.repo))) {
      problems.push(`${pathName}.repo must look like owner/name`)
    }
    if (entry.events !== undefined) {
      if (!Array.isArray(entry.events)) problems.push(`${pathName}.events must be an array`)
      else {
        for (const event of entry.events) {
          if (!GITHUB_EVENTS.has(String(event))) problems.push(`${pathName}.events contains "${event}"`)
        }
      }
    }
    validateIgnoredActors(entry, pathName, problems)
    validateDedupeGroup(entry, pathName, problems)
  }

  if (type === 'hive') {
    if (typeof entry.account !== 'string' || !/^[a-z0-9.-]{1,40}$/i.test(entry.account)) {
      problems.push(`${pathName}.account must be a Hive username`)
    }
    if (entry.types !== undefined) {
      if (!Array.isArray(entry.types) || entry.types.length === 0) {
        problems.push(`${pathName}.types must be a non-empty array`)
      } else {
        for (const kind of entry.types) {
          if (!HIVE_TYPES.has(String(kind))) problems.push(`${pathName}.types contains "${kind}"`)
        }
      }
    }
    if (entry.api !== undefined) assertUrl(problems, `${pathName}.api`, entry.api)
    if (entry.frontend !== undefined) assertUrl(problems, `${pathName}.frontend`, entry.frontend)
    if (entry.limit !== undefined) int(entry.limit, `${pathName}.limit`, problems, 10, 1, 50)
  }

  if (type === 'github-ci') {
    if (typeof entry.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(entry.repo)) {
      problems.push(`${pathName}.repo must look like owner/name`)
    }
    if (entry.branch !== undefined && typeof entry.branch !== 'string')
      problems.push(`${pathName}.branch must be a string`)
    if (entry.notifyRecovery !== undefined && typeof entry.notifyRecovery !== 'boolean') {
      problems.push(`${pathName}.notifyRecovery must be a boolean`)
    }
  }
}

function validateDigestEntry(
  entry: Record<string, unknown>,
  pathName: string,
  problems: string[],
  ids: Set<string>,
  digestIds: Set<string>,
  digests: DigestConfig[],
): void {
  const id = typeof entry.id === 'string' ? entry.id : ''
  if (!/^[a-z0-9-]{1,40}$/.test(id)) problems.push(`${pathName}.id must be lowercase kebab-case`)
  else if (digestIds.has(id)) problems.push(`${pathName}.id duplicates "${id}"`)
  digestIds.add(id)
  if (typeof entry.title !== 'string' || entry.title.length < 1 || entry.title.length > 100) {
    problems.push(`${pathName}.title must be 1-100 characters`)
  }
  if (typeof entry.channelKey !== 'string' || !/^[a-z0-9-]+$/.test(entry.channelKey)) {
    problems.push(`${pathName}.channelKey must be lowercase kebab-case`)
  }
  if (entry.kind !== undefined && !KINDS.has(entry.kind as AnnouncementKind)) {
    problems.push(`${pathName}.kind must be announcement, release, event, or digest`)
  }
  const intervalHours = int(entry.intervalHours, `${pathName}.intervalHours`, problems, 168, 1, 720)
  const windowHours = int(entry.windowHours, `${pathName}.windowHours`, problems, intervalHours, 1, 720)
  const maxItems = int(entry.maxItems, `${pathName}.maxItems`, problems, 8, 1, 20)
  const catchUpMinutes = int(entry.catchUpMinutes, `${pathName}.catchUpMinutes`, problems, 60, 0, 10_080)
  if (entry.sources !== undefined && !Array.isArray(entry.sources)) {
    problems.push(`${pathName}.sources must be an array`)
  } else if (Array.isArray(entry.sources)) {
    for (const sourceId of entry.sources) {
      if (!ids.has(String(sourceId))) problems.push(`${pathName}.sources references unknown source "${sourceId}"`)
    }
  }
  const mode = entry.mode === undefined ? 'recent' : entry.mode
  if (mode !== 'recent' && mode !== 'merged-pulls') {
    problems.push(`${pathName}.mode must be recent or merged-pulls`)
  }
  if (mode === 'merged-pulls' && (typeof entry.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(entry.repo))) {
    problems.push(`${pathName}.repo must look like owner/name for merged-pulls digests`)
  }
  if (entry.includeCommunityPulse !== undefined && typeof entry.includeCommunityPulse !== 'boolean') {
    problems.push(`${pathName}.includeCommunityPulse must be a boolean`)
  }
  const sections: DigestSection[] = []
  if (entry.sections !== undefined) {
    if (!Array.isArray(entry.sections)) {
      problems.push(`${pathName}.sections must be an array`)
    } else {
      for (const [sectionIndex, section] of entry.sections.entries()) {
        const sectionPath = `${pathName}.sections[${sectionIndex}]`
        if (!isObject(section)) {
          problems.push(`${sectionPath} must be an object`)
          continue
        }
        if (typeof section.name !== 'string' || section.name.length < 1 || section.name.length > 60) {
          problems.push(`${sectionPath}.name must be 1-60 characters`)
        }
        if (!Array.isArray(section.labels) || section.labels.length === 0) {
          problems.push(`${sectionPath}.labels must be a non-empty array`)
        } else {
          sections.push({
            name: String(section.name ?? ''),
            labels: section.labels.map((label: unknown) => String(label).toLowerCase()),
          })
        }
      }
    }
  }
  let cron: string | undefined
  if (entry.cron !== undefined) {
    if (typeof entry.cron !== 'string' || !entry.cron.trim()) {
      problems.push(`${pathName}.cron must be a cron string`)
    } else {
      const problem = validateCron(entry.cron)
      if (problem) problems.push(`${pathName}.cron: ${problem}`)
      else cron = entry.cron.trim()
    }
  }
  let timezone: string | undefined
  if (entry.timezone !== undefined) {
    if (typeof entry.timezone !== 'string' || !entry.timezone.trim()) {
      problems.push(`${pathName}.timezone must be an IANA timezone`)
    } else {
      const problem = validateTimezone(entry.timezone)
      if (problem) problems.push(`${pathName}.timezone: ${problem}`)
      else timezone = entry.timezone.trim()
    }
  }
  const ignoredActors = Array.isArray(entry.ignoredActors)
    ? entry.ignoredActors.map((actor: unknown) => String(actor))
    : undefined

  digests.push({
    id,
    title: String(entry.title ?? ''),
    channelKey: String(entry.channelKey ?? ''),
    kind: entry.kind as AnnouncementKind | undefined,
    intervalHours,
    catchUpMinutes,
    cron,
    timezone,
    ignoredActors,
    windowHours,
    sources: Array.isArray(entry.sources) ? entry.sources.map(String) : undefined,
    maxItems,
    mode: mode as 'recent' | 'merged-pulls',
    repo: typeof entry.repo === 'string' ? entry.repo : undefined,
    sections: sections.length > 0 ? sections : undefined,
    maxPerSection: int(entry.maxPerSection, `${pathName}.maxPerSection`, problems, 8, 1, 20),
    includeCommunityPulse: entry.includeCommunityPulse === true,
  })
}

export function loadSourcesConfig(path: string, env: Env = process.env): SourcesConfig {
  const fullPath = resolve(path)
  if (!existsSync(fullPath)) throw new ConfigError([`config not found: ${fullPath}`])
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(fullPath, 'utf8'))
  } catch (error) {
    throw new ConfigError([`invalid JSON: ${error instanceof Error ? error.message : String(error)}`])
  }

  const problems: string[] = []
  if (!isObject(raw)) throw new ConfigError(['config must be an object'])
  const data = substitute(raw, env) as Record<string, unknown>
  if (data.schemaVersion !== 1) problems.push('schemaVersion must be 1')

  const bot = isObject(data.bot) ? data.bot : {}
  assertUrl(problems, 'bot.url', bot.url ?? env.GUILDMOOT_URL ?? 'http://127.0.0.1:8790')
  const tokenEnv = typeof bot.tokenEnv === 'string' ? bot.tokenEnv : undefined
  const token = (tokenEnv ? env[tokenEnv] : undefined) ?? (typeof bot.token === 'string' ? bot.token : '') ?? ''
  if (!token) problems.push('bot.token is required (use ${ANNOUNCE_TOKEN} or bot.tokenEnv)')

  const http = isObject(data.http) ? data.http : {}
  const httpConfig = {
    enabled: http.enabled === undefined ? true : http.enabled === true,
    host: typeof http.host === 'string' ? http.host : (env.HTTP_HOST ?? '127.0.0.1'),
    port: int(http.port, 'http.port', problems, 8791, 1, 65535),
  }

  const sources = Array.isArray(data.sources) ? data.sources : []
  if (sources.length === 0) problems.push('sources must be a non-empty array')
  const ids = new Set<string>()
  const paths = new Set<string>([
    '/health',
    '/sync',
    '/queue/flush',
    '/queue/dead',
    '/queue/retry',
    '/queue/discard',
    '/digest',
    '/issue',
    '/deploy',
  ])

  for (const [index, entry] of sources.entries()) {
    const pathName = `sources[${index}]`
    if (!isObject(entry)) {
      problems.push(`${pathName} must be an object`)
      continue
    }
    const id = typeof entry.id === 'string' ? entry.id : ''
    if (!/^[a-z0-9-]{1,40}$/.test(id)) problems.push(`${pathName}.id must be lowercase kebab-case`)
    else if (ids.has(id)) problems.push(`${pathName}.id duplicates "${id}"`)
    ids.add(id)

    const type = entry.type
    if (!SOURCE_TYPES.has(String(type))) {
      problems.push(`${pathName}.type must be rss, github, x, webhook, hive, github-ci, or github-webhook`)
      continue
    }
    validateSourceEntry(entry, pathName, String(type), problems, paths, env)
  }

  const digests: DigestConfig[] = []
  const digestIds = new Set<string>()
  if (data.digests !== undefined) {
    if (!Array.isArray(data.digests)) problems.push('digests must be an array')
    else {
      for (const [index, entry] of data.digests.entries()) {
        const pathName = `digests[${index}]`
        if (!isObject(entry)) {
          problems.push(`${pathName} must be an object`)
          continue
        }
        validateDigestEntry(entry, pathName, problems, ids, digestIds, digests)
      }
    }
  }

  const alertsRaw = isObject(data.alerts) ? data.alerts : {}
  const alerts = {
    channelKey: typeof alertsRaw.channelKey === 'string' ? alertsRaw.channelKey : undefined,
    afterFailures: int(alertsRaw.afterFailures, 'alerts.afterFailures', problems, 3, 1, 20),
    cooldownSeconds: int(alertsRaw.cooldownSeconds, 'alerts.cooldownSeconds', problems, 3600, 60, 86_400),
  }
  const adminToken = (typeof http.adminToken === 'string' ? http.adminToken : undefined) ?? env.ADMIN_TOKEN
  const pollSeconds = int(data.pollSeconds, 'pollSeconds', problems, 300, 30, 86_400)
  const drainSeconds = int(data.drainSeconds, 'drainSeconds', problems, 30, 5, 300)
  const minGapSeconds = int(data.minGapSeconds, 'minGapSeconds', problems, 600, 0, 86_400)
  const maxPerRun = int(data.maxPerRun, 'maxPerRun', problems, 5, 1, 50)
  const maxAttempts = int(data.maxAttempts, 'maxAttempts', problems, 5, 1, 10)

  if (problems.length > 0) throw new ConfigError(problems)

  const config: SourcesConfig = {
    schemaVersion: 1,
    bot: {
      url: String(bot.url ?? env.GUILDMOOT_URL ?? 'http://127.0.0.1:8790'),
      token,
      defaultChannelKey: typeof bot.defaultChannelKey === 'string' ? bot.defaultChannelKey : 'announcements',
      defaultKind: KINDS.has(bot.defaultKind as AnnouncementKind)
        ? (bot.defaultKind as AnnouncementKind)
        : 'announcement',
    },
    http: httpConfig,
    databasePath:
      typeof data.databasePath === 'string' ? data.databasePath : (env.SOURCES_DATABASE ?? './data/sources.sqlite'),
    pollSeconds,
    drainSeconds,
    minGapSeconds,
    maxPerRun,
    maxAttempts,
    baselineOnFirstRun: data.baselineOnFirstRun === undefined ? true : data.baselineOnFirstRun === true,
    sources: sources as Source[],
    digests,
    alerts,
    adminToken,
  }

  // Normalise per-source defaults.
  for (const source of config.sources) {
    source.channelKey ??= config.bot.defaultChannelKey
    source.kind ??= config.bot.defaultKind
  }

  return config
}

export const sourceDefaults = {
  channelKey: 'announcements',
  kind: 'announcement' as AnnouncementKind,
}
