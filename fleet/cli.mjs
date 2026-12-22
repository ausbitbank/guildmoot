#!/usr/bin/env node
/**
 * Fleet deployment for Guildmoot.
 *
 * The kit owns the code and this tooling. A fleet root owns configuration only:
 *
 *   fleet.json
 *   servers/<name>/preset/        preset.json + copy/ (+ reference.json)
 *   servers/<name>/sources.json
 *   servers/<name>/bot.env        secrets, gitignored
 *   servers/<name>/sources.env    secrets, gitignored
 *   data/<name>/{bot,sources}     created on first apply
 *   backups/<name>                backup target
 *
 * Every server runs the same images with its own config, data, and ports.
 * The reference bot stays single-guild: one container per server.
 *
 * Usage:
 *   node fleet/cli.mjs --root ../guildmoot-fleet validate [all|<name>]
 *   node fleet/cli.mjs --root ../guildmoot-fleet build
 *   node fleet/cli.mjs --root ../guildmoot-fleet apply [all|<name>]
 *   node fleet/cli.mjs --root ../guildmoot-fleet status [all|<name>]
 *   node fleet/cli.mjs --root ../guildmoot-fleet backup [all|<name>]
 *   node fleet/cli.mjs --root ../guildmoot-fleet logs <name> [bot|sources]
 *   node fleet/cli.mjs --root ../guildmoot-fleet down [all|<name>]
 */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { substitutePlaceholders } from '../scripts/lib/placeholders.mjs'
import { validatePreset } from '../scripts/lib/validate.mjs'
import { loadReferenceDataset } from '../scripts/lib/reference.mjs'
import {
  SIDECAR_NAME,
  applyUpgrade,
  buildSourceSidecar,
  formatUpgradeReport,
  planUpgrade,
  readPresetFiles,
  readSourceSidecar,
  writeSourceSidecar,
} from '../scripts/lib/upgrade.mjs'
import { exportGuild, parseEnvFile } from './export.mjs'

const dockerCommand = (explicit) => explicit ?? process.env.GUILDMOOT_DOCKER ?? 'docker'
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const maskSecret = (value) => (value.length <= 8 ? '••••' : `${value.slice(0, 4)}…${value.slice(-4)}`)

const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const composeFile = join(kitRoot, 'fleet', 'compose.yml')
const INTERNAL_BOT_PORT = 8796
const INTERNAL_SOURCES_PORT = 8797
const SERVER_NAME = /^[a-z][a-z0-9-]{0,39}$/
const SNOWFLAKE = /^\d{15,22}$/
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function randomToken() {
  return randomBytes(32).toString('hex')
}

export function loadFleet(root, options = {}) {
  const path = join(root, 'fleet.json')
  if (!existsSync(path)) throw new Error(`no fleet.json in ${root}`)
  const fleet = JSON.parse(readFileSync(path, 'utf8'))
  return normaliseFleet(fleet, { root, ...options })
}

export function normaliseFleet(fleet, options = {}) {
  const root = resolve(options.root ?? '.')
  if (fleet?.schemaVersion !== 1) throw new Error('fleet.json: schemaVersion must be 1')
  if (!fleet.servers || typeof fleet.servers !== 'object') throw new Error('fleet.json: servers is required')
  const names = Object.keys(fleet.servers)
  if (names.length === 0) throw new Error('fleet.json: no servers defined')

  const ports = new Map()
  const servers = names.map((name) => {
    const entry = fleet.servers[name] ?? {}
    for (const key of ['botPort', 'sourcesPort']) {
      const port = entry[key]
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`fleet.json: ${name}.${key} must be a port number`)
      }
    }
    if (entry.botPort === entry.sourcesPort) {
      throw new Error(`fleet.json: ${name} reuses one port for bot and sources`)
    }
    for (const port of [entry.botPort, entry.sourcesPort]) {
      if (ports.has(port)) throw new Error(`fleet.json: port ${port} is used by ${ports.get(port)} and ${name}`)
      ports.set(port, name)
    }
    const serverDir = absolute(root, entry.dir ?? `servers/${name}`)
    return {
      name,
      root,
      serverDir,
      presetDir: absolute(root, entry.preset ?? join(serverDir, 'preset')),
      sourcesConfig: absolute(root, entry.sourcesConfig ?? join(serverDir, 'sources.json')),
      botEnv: absolute(root, entry.botEnv ?? join(serverDir, 'bot.env')),
      sourcesEnv: absolute(root, entry.sourcesEnv ?? join(serverDir, 'sources.env')),
      dataDir: absolute(root, entry.dataDir ?? `data/${name}`),
      backupDir: absolute(root, entry.backupDir ?? `backups/${name}`),
      botPort: entry.botPort,
      sourcesPort: entry.sourcesPort,
    }
  })

  return { ...fleet, root, servers }
}

function absolute(root, path) {
  return isAbsolute(path) ? path : resolve(root, path)
}

export function composeEnv(server, imageTag) {
  return {
    SERVER: server.name,
    SERVER_DIR: server.serverDir,
    PRESET_DIR: server.presetDir,
    SOURCES_CONFIG: server.sourcesConfig,
    DATA_DIR: server.dataDir,
    BACKUP_DIR: server.backupDir,
    BOT_PORT: String(server.botPort),
    SOURCES_PORT: String(server.sourcesPort),
    IMAGE_TAG: imageTag,
  }
}

export function requiredEnvKeys() {
  return {
    bot: ['DISCORD_TOKEN', 'DISCORD_GUILD_ID', 'ANNOUNCE_TOKEN', 'SOURCES_ADMIN_TOKEN'],
    sources: ['ANNOUNCE_TOKEN', 'ADMIN_TOKEN'],
  }
}

export function parseEnv(text) {
  const values = {}
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (match) values[match[1]] = match[2]
  }
  return values
}

export function checkSecrets(server) {
  const errors = []
  if (!existsSync(server.botEnv) || !existsSync(server.sourcesEnv)) return errors
  const bot = parseEnv(readFileSync(server.botEnv, 'utf8'))
  const sources = parseEnv(readFileSync(server.sourcesEnv, 'utf8'))
  for (const [file, values, keys] of [
    ['bot.env', bot, requiredEnvKeys().bot],
    ['sources.env', sources, requiredEnvKeys().sources],
  ]) {
    for (const key of keys) {
      if (!values[key]) errors.push(`${server.name}: ${file} is missing ${key}`)
    }
  }
  if (bot.ANNOUNCE_TOKEN && sources.ANNOUNCE_TOKEN && bot.ANNOUNCE_TOKEN !== sources.ANNOUNCE_TOKEN) {
    errors.push(`${server.name}: ANNOUNCE_TOKEN differs between bot.env and sources.env`)
  }
  if (bot.SOURCES_ADMIN_TOKEN && sources.ADMIN_TOKEN && bot.SOURCES_ADMIN_TOKEN !== sources.ADMIN_TOKEN) {
    errors.push(`${server.name}: SOURCES_ADMIN_TOKEN (bot) must equal ADMIN_TOKEN (sources)`)
  }
  return errors
}

export function checkServerPaths(server) {
  const problems = []
  const presetPath = join(server.presetDir, 'preset.json')
  if (!existsSync(presetPath)) problems.push(`${server.name}: missing preset at ${presetPath}`)
  if (!existsSync(server.sourcesConfig))
    problems.push(`${server.name}: missing sources config at ${server.sourcesConfig}`)
  for (const file of [server.botEnv, server.sourcesEnv]) {
    if (!existsSync(file)) problems.push(`${server.name}: missing env file ${file}`)
  }
  return problems
}

const SOURCE_KINDS = new Set(['announcement', 'release', 'event', 'digest'])
const SOURCE_TYPES = new Set(['rss', 'github', 'x', 'webhook', 'hive', 'github-ci', 'github-webhook'])
const GITHUB_EVENTS = new Set(['release', 'commit', 'issue', 'pull'])
const HIVE_TYPES = new Set(['devlog', 'tour', 'release', 'post'])
const RESERVED_SOURCE_PATHS = [
  '/health',
  '/sync',
  '/queue/flush',
  '/queue/dead',
  '/queue/retry',
  '/queue/discard',
  '/digest',
  '/issue',
  '/deploy',
]

function parseCronField(text, min, max, field) {
  const values = new Set()
  for (const part of text.split(',')) {
    if (!part) throw new Error(`${field}: empty item in "${text}"`)
    const [range, stepText] = part.split('/')
    if (range === undefined || range === '') throw new Error(`${field}: empty item in "${text}"`)
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1 || step > max) throw new Error(`${field}: step must be 1-${max}`)
    let start
    let end
    if (range === '*') {
      start = min
      end = max
    } else if (range.includes('-')) {
      const [fromText, toText] = range.split('-')
      start = Number(fromText)
      end = Number(toText)
    } else {
      start = Number(range)
      end = stepText === undefined ? start : max
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
      throw new Error(`${field}: "${part}" is outside ${min}-${max}`)
    }
    for (let value = start; value <= end; value += step) values.add(value)
  }
  if (values.size === 0) throw new Error(`${field}: no values`)
  return values
}

export function validateCronExpression(expression) {
  const fields = String(expression).trim().split(/\s+/)
  if (fields.length !== 5) return `cron must have five fields, got ${fields.length}`
  const specs = [
    ['minute', 0, 59],
    ['hour', 0, 23],
    ['day-of-month', 1, 31],
    ['month', 1, 12],
    ['day-of-week', 0, 7],
  ]
  for (const [index, [name, min, max]] of specs.entries()) {
    try {
      parseCronField(fields[index], min, max, name)
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  return undefined
}

function validTimezone(timezone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
    return true
  } catch {
    return false
  }
}

function sourcesUrlProblem(name, value, problems) {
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

function sourcesInt(value, name, problems, fallback, min, max) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    problems.push(`${name} must be an integer between ${min} and ${max}`)
    return fallback
  }
  return value
}

function checkSourcesEnvKey(entry, field, pathName, problems, options, reason) {
  const key = entry[field]
  if (typeof key !== 'string' || !key) {
    problems.push(`${pathName}.${field} is required so ${reason}`)
    return
  }
  if (options.envAvailable && !options.env[key]) {
    problems.push(`${pathName}.${field} "${key}" is empty`)
  }
}

function checkDedupeGroup(entry, pathName, problems) {
  if (entry.dedupeGroup !== undefined && !/^[a-z0-9-]{1,40}$/.test(String(entry.dedupeGroup))) {
    problems.push(`${pathName}.dedupeGroup must be lowercase kebab-case`)
  }
}

function checkIgnoredActors(entry, pathName, problems) {
  if (
    entry.ignoredActors !== undefined &&
    (!Array.isArray(entry.ignoredActors) ||
      entry.ignoredActors.some((actor) => typeof actor !== 'string' || !actor.trim() || actor.length > 60))
  ) {
    problems.push(`${pathName}.ignoredActors must be an array of GitHub logins`)
  }
}

function validateSourceEntry(entry, pathName, type, problems, paths, options) {
  if (entry.channelKey !== undefined && !/^[a-z0-9-]+$/.test(String(entry.channelKey))) {
    problems.push(`${pathName}.channelKey must be lowercase kebab-case`)
  }
  if (entry.roleKey !== undefined && !/^[a-z0-9-]+$/.test(String(entry.roleKey))) {
    problems.push(`${pathName}.roleKey must be lowercase kebab-case`)
  }
  if (entry.kind !== undefined && !SOURCE_KINDS.has(entry.kind)) {
    problems.push(`${pathName}.kind must be announcement, release, event, or digest`)
  }
  if (entry.native !== undefined && typeof entry.native !== 'boolean') {
    problems.push(`${pathName}.native must be a boolean`)
  }
  if (entry.pollSeconds !== undefined)
    sourcesInt(entry.pollSeconds, `${pathName}.pollSeconds`, problems, 300, 30, 86_400)
  if (entry.ttlSeconds !== undefined) {
    sourcesInt(entry.ttlSeconds, `${pathName}.ttlSeconds`, problems, 3600, 1, 31_536_000)
  }

  if (type === 'rss') {
    sourcesUrlProblem(`${pathName}.url`, entry.url, problems)
    if (entry.include !== undefined && typeof entry.include !== 'string') {
      problems.push(`${pathName}.include must be a regex string`)
    }
    if (entry.exclude !== undefined && typeof entry.exclude !== 'string') {
      problems.push(`${pathName}.exclude must be a regex string`)
    }
    for (const field of ['include', 'exclude']) {
      if (typeof entry[field] === 'string') {
        try {
          new RegExp(entry[field])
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
    if (entry.branch !== undefined && typeof entry.branch !== 'string') {
      problems.push(`${pathName}.branch must be a string`)
    }
    if (entry.labels !== undefined && !Array.isArray(entry.labels)) {
      problems.push(`${pathName}.labels must be an array`)
    }
    if (entry.groupCommits !== undefined && typeof entry.groupCommits !== 'boolean') {
      problems.push(`${pathName}.groupCommits must be a boolean`)
    }
    checkIgnoredActors(entry, pathName, problems)
    checkDedupeGroup(entry, pathName, problems)
  }

  if (type === 'x') {
    if (typeof entry.screenName !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(entry.screenName)) {
      problems.push(`${pathName}.screenName must be a valid X handle without @`)
    }
    if (entry.url !== undefined) sourcesUrlProblem(`${pathName}.url`, entry.url, problems)
    if (entry.limit !== undefined) sourcesInt(entry.limit, `${pathName}.limit`, problems, 10, 1, 50)
    if (entry.replies !== undefined && typeof entry.replies !== 'boolean') {
      problems.push(`${pathName}.replies must be a boolean`)
    }
  }

  if (type === 'webhook' || type === 'github-webhook') {
    if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
      problems.push(`${pathName}.path must start with /`)
    } else if (paths.has(entry.path)) {
      problems.push(`${pathName}.path duplicates "${entry.path}"`)
    } else {
      paths.add(entry.path)
    }
    if (type === 'webhook') {
      checkSourcesEnvKey(entry, 'tokenEnv', pathName, problems, options, 'the webhook is authenticated')
    } else {
      checkSourcesEnvKey(entry, 'secretEnv', pathName, problems, options, 'the signature can be verified')
      if (entry.repo !== undefined && (typeof entry.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(entry.repo))) {
        problems.push(`${pathName}.repo must look like owner/name`)
      }
      if (entry.events !== undefined) {
        if (!Array.isArray(entry.events)) {
          problems.push(`${pathName}.events must be an array`)
        } else {
          for (const event of entry.events) {
            if (!GITHUB_EVENTS.has(String(event))) problems.push(`${pathName}.events contains "${event}"`)
          }
        }
      }
      checkIgnoredActors(entry, pathName, problems)
      checkDedupeGroup(entry, pathName, problems)
    }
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
    if (entry.api !== undefined) sourcesUrlProblem(`${pathName}.api`, entry.api, problems)
    if (entry.frontend !== undefined) sourcesUrlProblem(`${pathName}.frontend`, entry.frontend, problems)
    if (entry.limit !== undefined) sourcesInt(entry.limit, `${pathName}.limit`, problems, 10, 1, 50)
  }

  if (type === 'github-ci') {
    if (typeof entry.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(entry.repo)) {
      problems.push(`${pathName}.repo must look like owner/name`)
    }
    if (entry.branch !== undefined && typeof entry.branch !== 'string') {
      problems.push(`${pathName}.branch must be a string`)
    }
    if (entry.notifyRecovery !== undefined && typeof entry.notifyRecovery !== 'boolean') {
      problems.push(`${pathName}.notifyRecovery must be a boolean`)
    }
  }
}

function validateDigestEntry(entry, pathName, problems, ids, digestIds, options) {
  const id = typeof entry.id === 'string' ? entry.id : ''
  if (!/^[a-z0-9-]{1,40}$/.test(id)) problems.push(`${pathName}.id must be lowercase kebab-case`)
  else if (digestIds.has(id)) problems.push(`${pathName}.id duplicates "${id}"`)
  digestIds.add(id)
  if (typeof entry.title !== 'string' || entry.title.length < 1 || entry.title.length > 100) {
    problems.push(`${pathName}.title must be 1-100 characters`)
  }
  if (typeof entry.channelKey !== 'string' || !/^[a-z0-9-]+$/.test(entry.channelKey)) {
    problems.push(`${pathName}.channelKey must be lowercase kebab-case`)
  } else if (options.channelKeys && !options.channelKeys.has(entry.channelKey)) {
    problems.push(`digest "${id}" posts to unknown channel key "${entry.channelKey}"`)
  }
  if (entry.kind !== undefined && !SOURCE_KINDS.has(entry.kind)) {
    problems.push(`${pathName}.kind must be announcement, release, event, or digest`)
  }
  const intervalHours = sourcesInt(entry.intervalHours, `${pathName}.intervalHours`, problems, 168, 1, 720)
  sourcesInt(entry.windowHours, `${pathName}.windowHours`, problems, intervalHours, 1, 720)
  sourcesInt(entry.maxItems, `${pathName}.maxItems`, problems, 8, 1, 20)
  sourcesInt(entry.catchUpMinutes, `${pathName}.catchUpMinutes`, problems, 60, 0, 10_080)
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
        }
      }
    }
  }
  if (entry.cron !== undefined) {
    if (typeof entry.cron !== 'string' || !entry.cron.trim()) {
      problems.push(`${pathName}.cron must be a cron string`)
    } else {
      const problem = validateCronExpression(entry.cron)
      if (problem) problems.push(`${pathName}.cron: ${problem}`)
    }
  }
  if (entry.timezone !== undefined) {
    if (typeof entry.timezone !== 'string' || !entry.timezone.trim()) {
      problems.push(`${pathName}.timezone must be an IANA timezone`)
    } else if (!validTimezone(entry.timezone.trim())) {
      problems.push(`${pathName}.timezone: unknown timezone "${entry.timezone}"`)
    }
  }
  sourcesInt(entry.maxPerSection, `${pathName}.maxPerSection`, problems, 8, 1, 20)
}

export function validateSourcesConfig(config, options = {}) {
  const problems = []
  const warnings = []
  if (!isObject(config)) return { problems: ['config must be an object'], warnings }
  if (config.schemaVersion !== 1) problems.push('schemaVersion must be 1')

  const bot = isObject(config.bot) ? config.bot : {}
  if (config.bot !== undefined && !isObject(config.bot)) problems.push('bot must be an object')
  if (bot.url !== undefined) sourcesUrlProblem('bot.url', bot.url, problems)
  const tokenEnv = typeof bot.tokenEnv === 'string' ? bot.tokenEnv : undefined
  const token = typeof bot.token === 'string' ? bot.token : ''
  const hasEnvToken = Boolean(tokenEnv && options.envAvailable && options.env?.[tokenEnv])
  if (bot.tokenEnv !== undefined && (typeof bot.tokenEnv !== 'string' || !bot.tokenEnv)) {
    problems.push('bot.tokenEnv must be a non-empty string')
  }
  if (!token && !hasEnvToken && !(tokenEnv && !options.envAvailable)) {
    problems.push('bot.token is required (use ${ANNOUNCE_TOKEN} or bot.tokenEnv)')
  }
  if (bot.defaultChannelKey !== undefined && typeof bot.defaultChannelKey !== 'string') {
    problems.push('bot.defaultChannelKey must be a string')
  }
  if (bot.defaultKind !== undefined && !SOURCE_KINDS.has(bot.defaultKind)) {
    problems.push('bot.defaultKind must be announcement, release, event, or digest')
  }

  if (config.http !== undefined && !isObject(config.http)) problems.push('http must be an object')
  const http = isObject(config.http) ? config.http : {}
  if (http.enabled !== undefined && typeof http.enabled !== 'boolean') problems.push('http.enabled must be a boolean')
  if (http.port !== undefined) sourcesInt(http.port, 'http.port', problems, 8791, 1, 65535)

  const defaultChannelKey = typeof bot.defaultChannelKey === 'string' ? bot.defaultChannelKey : 'announcements'
  if (options.channelKeys && !options.channelKeys.has(defaultChannelKey)) {
    problems.push(`bot.defaultChannelKey references unknown channel key "${defaultChannelKey}"`)
  }

  const sources = Array.isArray(config.sources) ? config.sources : []
  if (sources.length === 0) problems.push('sources must be a non-empty array')
  const ids = new Set()
  const paths = new Set(RESERVED_SOURCE_PATHS)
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
    validateSourceEntry(entry, pathName, String(type), problems, paths, { ...options, env: options.env ?? {} })
    if (typeof entry.channelKey === 'string' && options.channelKeys && !options.channelKeys.has(entry.channelKey)) {
      problems.push(`source "${id}" posts to unknown channel key "${entry.channelKey}"`)
    }
    if (typeof entry.roleKey === 'string' && options.roleKeys && !options.roleKeys.has(entry.roleKey)) {
      problems.push(`source "${id}" references unknown role key "${entry.roleKey}"`)
    }
  }

  const digestIds = new Set()
  if (config.digests !== undefined) {
    if (!Array.isArray(config.digests)) {
      problems.push('digests must be an array')
    } else {
      for (const [index, entry] of config.digests.entries()) {
        const pathName = `digests[${index}]`
        if (!isObject(entry)) {
          problems.push(`${pathName} must be an object`)
          continue
        }
        validateDigestEntry(entry, pathName, problems, ids, digestIds, options)
      }
    }
  }

  if (isObject(config.alerts)) {
    const alerts = config.alerts
    if (alerts.channelKey !== undefined) {
      if (typeof alerts.channelKey !== 'string') {
        problems.push('alerts.channelKey must be a string')
      } else if (options.channelKeys && !options.channelKeys.has(alerts.channelKey)) {
        problems.push(`alerts.channelKey references unknown channel key "${alerts.channelKey}"`)
      }
    }
    sourcesInt(alerts.afterFailures, 'alerts.afterFailures', problems, 3, 1, 20)
    sourcesInt(alerts.cooldownSeconds, 'alerts.cooldownSeconds', problems, 3600, 60, 86_400)
  } else if (config.alerts !== undefined) {
    problems.push('alerts must be an object')
  }

  sourcesInt(config.pollSeconds, 'pollSeconds', problems, 300, 30, 86_400)
  sourcesInt(config.drainSeconds, 'drainSeconds', problems, 30, 5, 300)
  sourcesInt(config.minGapSeconds, 'minGapSeconds', problems, 600, 0, 86_400)
  sourcesInt(config.maxPerRun, 'maxPerRun', problems, 5, 1, 50)
  sourcesInt(config.maxAttempts, 'maxAttempts', problems, 5, 1, 10)
  return { problems, warnings }
}

function validateReferenceFile(presetDir, referencePath, errors) {
  const { problems } = loadReferenceDataset(presetDir, referencePath)
  errors.push(...problems)
}

export function validateServer(server, options = {}) {
  const errors = []
  const warnings = []
  const strict = Boolean(options.strict)
  const requireSecrets = Boolean(options.requireSecrets || strict)
  const presetPath = join(server.presetDir, 'preset.json')

  let preset = null
  let presetParsed = false
  if (!existsSync(presetPath)) {
    errors.push(`${server.name}: missing preset at ${presetPath}`)
  } else {
    try {
      preset = JSON.parse(readFileSync(presetPath, 'utf8'))
      presetParsed = true
    } catch (error) {
      errors.push(
        `${server.name}: preset.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  if (presetParsed) {
    const readCopy = (relativePath) => {
      const path = resolve(server.presetDir, relativePath)
      if (!path.startsWith(resolve(server.presetDir) + '/') || !existsSync(path) || !statSync(path).isFile()) {
        return null
      }
      return readFileSync(path, 'utf8')
    }
    const result = validatePreset(preset, { readCopy, strict })
    errors.push(...result.errors.map((error) => `${server.name}: ${error}`))
    warnings.push(...result.warnings.map((warning) => `${server.name}: ${warning}`))
    if (preset && isObject(preset) && preset.reference !== undefined) {
      if (typeof preset.reference !== 'string' || !preset.reference.trim()) {
        errors.push(`${server.name}: preset.reference must be a preset-relative path`)
      } else {
        const referenceErrors = []
        validateReferenceFile(server.presetDir, preset.reference, referenceErrors)
        errors.push(...referenceErrors.map((error) => `${server.name}: ${error}`))
      }
    }
  }

  const channelKeys = new Set(
    Array.isArray(preset?.channels)
      ? preset.channels.filter((channel) => typeof channel?.key === 'string').map((channel) => channel.key)
      : [],
  )
  const roleKeys = new Set(
    Array.isArray(preset?.roles)
      ? preset.roles.filter((role) => typeof role?.key === 'string').map((role) => role.key)
      : [],
  )

  let sourcesConfig = null
  let sourcesParsed = false
  if (!existsSync(server.sourcesConfig)) {
    errors.push(`${server.name}: missing sources config at ${server.sourcesConfig}`)
  } else {
    try {
      sourcesConfig = JSON.parse(readFileSync(server.sourcesConfig, 'utf8'))
      sourcesParsed = true
    } catch (error) {
      errors.push(
        `${server.name}: sources config is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  if (sourcesParsed) {
    const sourcesEnvExists = existsSync(server.sourcesEnv)
    const envValues = sourcesEnvExists ? parseEnv(readFileSync(server.sourcesEnv, 'utf8')) : {}
    const result = validateSourcesConfig(sourcesConfig, {
      channelKeys: presetParsed ? channelKeys : undefined,
      roleKeys: presetParsed ? roleKeys : undefined,
      env: envValues,
      envAvailable: sourcesEnvExists,
    })
    errors.push(...result.problems.map((problem) => `${server.name}: ${problem}`))
    warnings.push(...result.warnings.map((warning) => `${server.name}: ${warning}`))

    if (isObject(sourcesConfig)) {
      const http = isObject(sourcesConfig.http) ? sourcesConfig.http : {}
      if (http.port !== INTERNAL_SOURCES_PORT) {
        errors.push(
          `${server.name}: sources.http.port must be ${INTERNAL_SOURCES_PORT} inside the fleet, found ${http.port}`,
        )
      }
      if (http.host !== undefined) {
        warnings.push(`${server.name}: remove sources.http.host; the fleet sets HTTP_HOST=0.0.0.0`)
      }
      if (sourcesConfig.bot?.url !== undefined) {
        warnings.push(`${server.name}: remove sources.bot.url; the fleet sets GUILDMOOT_URL`)
      }
      if (sourcesConfig.bot?.token !== '${ANNOUNCE_TOKEN}') {
        warnings.push(`${server.name}: sources.bot.token should be "\${ANNOUNCE_TOKEN}"`)
      }
    }
  }

  for (const file of [server.botEnv, server.sourcesEnv]) {
    if (!existsSync(file)) {
      const message = `${server.name}: missing env file ${file}`
      if (requireSecrets) errors.push(message)
      else warnings.push(message)
    }
  }
  errors.push(...checkSecrets(server))

  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] }
}

function gitRef(root) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return undefined
  }
}

export function imageTagFor(fleet) {
  return fleet.imageTag ?? `guildmoot-${gitRef(kitRoot) ?? 'local'}`
}

function run(command, args, options = {}) {
  return execFileSync(command, args, { stdio: 'inherit', ...options })
}

function tryCapture(command, args, options = {}) {
  try {
    const out = execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    })
    return { ok: true, out: String(out).trim() }
  } catch (error) {
    return {
      ok: false,
      out: String(error?.stdout ?? '').trim(),
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function composeArgs(server, args) {
  return ['compose', '-p', `guildmoot-${server.name}`, '-f', composeFile, ...args]
}

function compose(server, tag, args, options = {}) {
  const { docker, ...execOptions } = options
  return run(dockerCommand(docker), composeArgs(server, args), {
    cwd: fleetRootFor(server),
    env: { ...process.env, ...composeEnv(server, tag) },
    ...execOptions,
  })
}

function composeCapture(server, tag, args, options = {}) {
  const { docker, ...execOptions } = options
  return tryCapture(dockerCommand(docker), composeArgs(server, args), {
    cwd: fleetRootFor(server),
    env: { ...process.env, ...composeEnv(server, tag) },
    ...execOptions,
  })
}

function dockerCapture(args, options = {}) {
  const { docker, ...execOptions } = options
  return tryCapture(dockerCommand(docker), args, execOptions)
}

function fleetRootFor(server) {
  return server.root
}

async function health(port, label) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })
      if (response.ok) {
        const body = await response.json()
        console.log(`  ${label} :${port} ok — ${JSON.stringify(body).slice(0, 140)}`)
        return true
      }
    } catch {
      // not up yet
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000))
  }
  console.error(`  ${label} :${port} did not answer /health`)
  return false
}

function listPresets() {
  const directory = join(kitRoot, 'presets')
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(directory, entry.name, 'preset.json')))
    .map((entry) => entry.name)
    .sort()
}

function resolvePresetDir(preset) {
  const wanted = preset ?? 'oss-project'
  const candidates = []
  if (!wanted.includes('/') && !wanted.includes('\\')) candidates.push(join(kitRoot, 'presets', wanted))
  candidates.push(resolve(process.cwd(), wanted), resolve(kitRoot, wanted))
  const found = candidates.find((candidate) => existsSync(join(candidate, 'preset.json')))
  if (!found) {
    throw new Error(`unknown preset "${wanted}"; available: ${listPresets().join(', ') || 'none'}`)
  }
  return found
}

function presetReference(presetDir) {
  const presetsRoot = resolve(kitRoot, 'presets')
  const rel = relative(presetsRoot, resolve(presetDir))
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
    return { sourcePreset: rel, sourcePath: `presets/${rel}` }
  }
  const absolute = resolve(presetDir)
  return { sourcePreset: absolute, sourcePath: absolute }
}

function choosePorts(fleet, requested) {
  const used = new Set()
  for (const entry of Object.values(fleet.servers ?? {})) {
    for (const key of ['botPort', 'sourcesPort']) {
      if (Number.isInteger(entry?.[key])) used.add(entry[key])
    }
  }
  if (requested) {
    const match = /^(\d{2,5})\s*[,-]\s*(\d{2,5})$/.exec(String(requested))
    if (!match) throw new Error('--ports must look like 8800,8801')
    const botPort = Number.parseInt(match[1], 10)
    const sourcesPort = Number.parseInt(match[2], 10)
    if (botPort < 1 || botPort > 65535 || sourcesPort < 1 || sourcesPort > 65535) {
      throw new Error('ports must be between 1 and 65535')
    }
    if (botPort === sourcesPort) throw new Error('bot and sources ports must differ')
    if (used.has(botPort) || used.has(sourcesPort)) {
      throw new Error(`ports ${botPort}/${sourcesPort} are already used in fleet.json`)
    }
    return [botPort, sourcesPort]
  }
  let port = 8800
  while (port < 65535) {
    if (!used.has(port) && !used.has(port + 1)) return [port, port + 1]
    port += 2
  }
  throw new Error('no free port pair found')
}

function channelKey(preset, preferred, predicate) {
  const channels = Array.isArray(preset.channels) ? preset.channels : []
  return channels.find((channel) => channel.key === preferred)?.key ?? channels.find(predicate)?.key ?? channels[0]?.key
}

function sourcesConfig(preset, options) {
  const announcementKey = channelKey(preset, 'announcements', (channel) => channel.type === 'announcement')
  const generalKey = channelKey(preset, 'general', (channel) => channel.type === 'text' && channel.access === 'open')
  const githubKey = channelKey(
    preset,
    'github',
    (channel) => channel.name === 'repository-activity' || channel.key === 'devchat',
  )
  const digestKey = channelKey(preset, 'announcements', (channel) => channel.type === 'announcement')
  const repo = options.repo
  const sources = []
  const digests = []
  if (repo) {
    sources.push({
      id: 'repository',
      type: 'github',
      repo,
      events: ['release', 'commit', 'pull', 'issue'],
      branch: options.branch ?? 'main',
      channelKey: githubKey,
      kind: 'announcement',
      limit: 5,
      groupCommits: true,
    })
    digests.push({
      id: 'weekly',
      title: 'Weekly update',
      channelKey: digestKey,
      kind: 'digest',
      intervalHours: 168,
      windowHours: 168,
      maxItems: 8,
      mode: 'merged-pulls',
      repo,
      includeCommunityPulse: true,
      maxPerSection: 8,
      sections: [
        { name: 'Features', labels: ['feature', 'enhancement'] },
        { name: 'Fixes', labels: ['bug', 'fix'] },
        { name: 'Docs', labels: ['documentation', 'docs'] },
        { name: 'Under the hood', labels: ['chore', 'refactor', 'ci', 'dependencies'] },
      ],
    })
  }
  return {
    schemaVersion: 1,
    bot: {
      token: '${ANNOUNCE_TOKEN}',
      defaultChannelKey: announcementKey,
      defaultKind: 'announcement',
    },
    http: { enabled: true, port: INTERNAL_SOURCES_PORT },
    databasePath: './data/sources.sqlite',
    pollSeconds: 300,
    drainSeconds: 30,
    minGapSeconds: 600,
    maxPerRun: 5,
    maxAttempts: 5,
    baselineOnFirstRun: true,
    alerts: {
      channelKey: generalKey,
      afterFailures: 3,
      cooldownSeconds: 3600,
    },
    sources,
    digests,
  }
}

function replaceInDirectory(directory, transform) {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const target = join(directory, entry.name)
    if (entry.isDirectory()) replaceInDirectory(target, transform)
    else if (entry.isFile() && entry.name.endsWith('.md')) {
      writeFileSync(target, transform(readFileSync(target, 'utf8')))
    }
  }
}

/**
 * Scaffold a new server directory from a preset. Secrets that already exist are
 * kept: `--force` replaces the preset and fleet entry, never the env files.
 */
export function newServer(root, options = {}) {
  const name = options.name
  if (!SERVER_NAME.test(name ?? '')) {
    throw new Error('server name must be lowercase kebab-case, start with a letter, and be at most 40 characters')
  }
  const fleetPath = join(root, 'fleet.json')
  if (!existsSync(fleetPath)) throw new Error(`no fleet.json in ${root}`)
  const fleet = readJson(fleetPath)
  if (fleet.schemaVersion !== 1) throw new Error('fleet.json: schemaVersion must be 1')
  if (!fleet.servers || typeof fleet.servers !== 'object') throw new Error('fleet.json: servers is required')

  const serverDir = join(root, 'servers', name)
  if (fleet.servers[name] && !options.force) {
    throw new Error(`servers/${name} is already in fleet.json; pass --force to replace the preset`)
  }
  if (existsSync(serverDir) && !options.force) {
    throw new Error(`servers/${name} already exists; pass --force to replace the preset`)
  }

  const guildId = options.guildId ?? ''
  const clientId = options.clientId ?? ''
  for (const [label, value] of [
    ['guild id', guildId],
    ['client id', clientId],
    ['owner id', options.ownerId ?? ''],
  ]) {
    if (value && !SNOWFLAKE.test(value)) throw new Error(`${label} must be a Discord snowflake`)
  }
  const repo = options.repo ?? ''
  if (repo && !REPO.test(repo)) throw new Error('--repo must look like owner/name')

  const presetSource = resolvePresetDir(options.preset)
  const baseFiles = readPresetFiles(presetSource)
  const sourceRef = presetReference(presetSource)
  const preset = readJson(join(presetSource, 'preset.json'))
  const displayName = (options.displayName ?? preset.name).trim()
  if (displayName.length < 3 || displayName.length > 80) {
    throw new Error('display name must be 3-80 characters')
  }
  const description = (options.description ?? preset.description).trim()
  const sourceUrl = options.sourceUrl ?? (repo ? `https://github.com/${repo}` : '')
  const ports = choosePorts(fleet, options.ports)

  const presetDir = join(serverDir, 'preset')
  mkdirSync(serverDir, { recursive: true })
  if (options.force && existsSync(presetDir)) {
    rmSync(presetDir, { recursive: true, force: true })
  }
  cpSync(presetSource, presetDir, { recursive: true })
  const copied = readJson(join(presetDir, 'preset.json'))
  copied.id = name
  copied.name = displayName
  copied.description = description
  writeJson(join(presetDir, 'preset.json'), copied)
  writeSourceSidecar(
    presetDir,
    buildSourceSidecar({
      sourcePreset: sourceRef.sourcePreset,
      sourcePath: sourceRef.sourcePath,
      sourceVersion: readJson(join(kitRoot, 'package.json')).version ?? '',
      localId: name,
      baseFiles,
    }),
  )
  replaceInDirectory(join(presetDir, 'copy'), (content) =>
    substitutePlaceholders(content, { PROJECT: displayName }).split('[PROJECT NAME]').join(displayName),
  )

  const sourcesPath = join(serverDir, 'sources.json')
  const sourcesCreated = !existsSync(sourcesPath) || Boolean(options.forceConfig ?? options['force-config'])
  if (sourcesCreated) writeJson(sourcesPath, sourcesConfig(copied, { ...options, repo }))

  const botEnvPath = join(serverDir, 'bot.env')
  const sourcesEnvPath = join(serverDir, 'sources.env')
  const botEnvCreated = !existsSync(botEnvPath)
  const sourcesEnvCreated = !existsSync(sourcesEnvPath)
  const existingBot = botEnvCreated ? {} : parseEnv(readFileSync(botEnvPath, 'utf8'))
  const existingSources = sourcesEnvCreated ? {} : parseEnv(readFileSync(sourcesEnvPath, 'utf8'))
  const announceToken = existingBot.ANNOUNCE_TOKEN ?? existingSources.ANNOUNCE_TOKEN ?? randomToken()
  const adminToken = existingBot.SOURCES_ADMIN_TOKEN ?? existingSources.ADMIN_TOKEN ?? randomToken()
  if (botEnvCreated) {
    writeFileSync(
      botEnvPath,
      [
        '# Discord application. Fill DISCORD_TOKEN and DISCORD_CLIENT_ID from the portal.',
        `DISCORD_TOKEN=`,
        `DISCORD_GUILD_ID=${guildId}`,
        `DISCORD_CLIENT_ID=${clientId}`,
        '',
        '# Generated local control-API tokens. This file is gitignored.',
        `ANNOUNCE_TOKEN=${announceToken}`,
        `SOURCES_ADMIN_TOKEN=${adminToken}`,
        '',
        '# Optional project metadata',
        `SOURCE_URL=${sourceUrl}`,
        `ISSUE_DEFAULT_REPO=${repo}`,
        `OWNER_DISCORD_IDS=${options.ownerId ?? ''}`,
        '',
        '# Runtime',
        'LOG_LEVEL=info',
        'REGISTER_COMMANDS=true',
        'MODERATION_ENABLED=true',
        'HONEYPOT_TIMEOUT_MINUTES=60',
        'JOIN_ALERTS_ENABLED=false',
        'HELP_NUDGE_ENABLED=true',
        'HELP_NUDGE_HOURS=48',
        'HTTP_ENABLED=true',
        '',
      ].join('\n'),
      { mode: 0o600 },
    )
  }
  if (sourcesEnvCreated) {
    writeFileSync(
      sourcesEnvPath,
      [
        '# Must match ANNOUNCE_TOKEN in bot.env',
        `ANNOUNCE_TOKEN=${existingBot.ANNOUNCE_TOKEN ?? announceToken}`,
        '# Must match SOURCES_ADMIN_TOKEN in bot.env',
        `ADMIN_TOKEN=${existingBot.SOURCES_ADMIN_TOKEN ?? adminToken}`,
        '',
        'GITHUB_TOKEN=',
        'GITHUB_ISSUE_TOKEN=',
        `ISSUE_REPOS=${repo}`,
        'LOG_LEVEL=info',
        '',
      ].join('\n'),
      { mode: 0o600 },
    )
  }

  fleet.servers[name] = { botPort: ports[0], sourcesPort: ports[1] }
  writeJson(fleetPath, fleet)
  mkdirSync(join(root, 'data', name, 'bot'), { recursive: true })
  mkdirSync(join(root, 'data', name, 'sources'), { recursive: true })
  mkdirSync(join(root, 'backups', name), { recursive: true })

  const presetRoot = resolve(presetDir)
  const result = validatePreset(copied, {
    readCopy: (relative) => {
      const target = resolve(presetDir, relative)
      if (!target.startsWith(`${presetRoot}/`) || !existsSync(target) || !statSync(target).isFile()) return null
      return readFileSync(target, 'utf8')
    },
  })

  return {
    name,
    serverDir,
    presetDir,
    ports,
    repo,
    sourcesCreated,
    botEnvCreated,
    sourcesEnvCreated,
    errors: result.errors,
    warnings: result.warnings,
  }
}

function setEnvValues(text, updates) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const seen = new Set()
  const next = lines.map((line) => {
    const match = /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(line)
    if (match && Object.hasOwn(updates, match[1])) {
      seen.add(match[1])
      return `${match[1]}=${updates[match[1]]}`
    }
    return line
  })
  for (const [key, value] of Object.entries(updates)) {
    if (seen.has(key)) continue
    if (next.length > 0 && next[next.length - 1] === '') next.splice(next.length - 1, 0, `${key}=${value}`)
    else next.push(`${key}=${value}`)
  }
  let result = next.join(eol)
  if (!result.endsWith(eol)) result += eol
  return result
}

function writePrivateFile(path, content) {
  const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
  writeFileSync(temp, content, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, path)
}

function atomicWritePair(entries) {
  const prepared = entries.map(([path, content]) => {
    const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
    writeFileSync(temp, content, { mode: 0o600 })
    chmodSync(temp, 0o600)
    return { path, temp, original: existsSync(path) ? readFileSync(path) : null }
  })
  let committed = 0
  try {
    for (const item of prepared) {
      renameSync(item.temp, item.path)
      chmodSync(item.path, 0o600)
      committed += 1
    }
  } catch (error) {
    for (const item of prepared) {
      if (existsSync(item.temp)) rmSync(item.temp, { force: true })
    }
    for (let index = 0; index < committed; index += 1) {
      const item = prepared[index]
      try {
        if (item.original === null) rmSync(item.path, { force: true })
        else writePrivateFile(item.path, item.original)
      } catch (rollbackError) {
        void rollbackError
      }
    }
    throw error
  }
}

export function rotateTokens(server) {
  if (!existsSync(server.botEnv)) throw new Error(`${server.name}: missing bot env at ${server.botEnv}`)
  if (!existsSync(server.sourcesEnv)) throw new Error(`${server.name}: missing sources env at ${server.sourcesEnv}`)
  const botText = readFileSync(server.botEnv, 'utf8')
  const sourcesText = readFileSync(server.sourcesEnv, 'utf8')
  const announceToken = randomToken()
  const adminToken = randomToken()
  atomicWritePair([
    [server.botEnv, setEnvValues(botText, { ANNOUNCE_TOKEN: announceToken, SOURCES_ADMIN_TOKEN: adminToken })],
    [server.sourcesEnv, setEnvValues(sourcesText, { ANNOUNCE_TOKEN: announceToken, ADMIN_TOKEN: adminToken })],
  ])
  return {
    name: server.name,
    changed: ['ANNOUNCE_TOKEN', 'SOURCES_ADMIN_TOKEN', 'ADMIN_TOKEN'],
    masked: {
      announceToken: maskSecret(announceToken),
      adminToken: maskSecret(adminToken),
    },
  }
}

export function botContainerRunning(server, tag, options = {}) {
  const result = composeCapture(server, tag, ['ps', '--status', 'running', '-q', 'bot'], options)
  return result.ok && result.out.split(/\r?\n/).some((line) => line.trim())
}

export function guardOneOffRun(server, script, tag, options = {}) {
  if (script !== 'setup' && script !== 'doctor') return undefined
  if (options.force) return undefined
  if (!botContainerRunning(server, tag, options)) return undefined
  return `refusing ${script} for ${server.name}: the bot container is running; stop it with "fleet down ${server.name}" or pass --force`
}

export function checkPortFree(port, host = '127.0.0.1') {
  return new Promise((resolvePromise) => {
    const probe = createServer()
    probe.unref()
    probe.once('error', () => resolvePromise(false))
    probe.listen({ port, host, exclusive: true }, () => {
      probe.close(() => resolvePromise(true))
    })
  })
}

function containerPlan(server, tag, service, options) {
  const ps = composeCapture(server, tag, ['ps', '-a', '-q', service], options)
  if (!ps.ok) {
    return {
      service,
      status: 'unknown',
      containerId: null,
      running: null,
      image: null,
      expectedImage: `guildmoot-${service}:${tag}`,
      wouldRecreate: null,
      reasons: ['docker is unavailable'],
    }
  }
  const containerId = ps.out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  if (!containerId) {
    return {
      service,
      status: 'absent',
      containerId: null,
      running: false,
      image: null,
      expectedImage: `guildmoot-${service}:${tag}`,
      wouldRecreate: true,
      reasons: ['container has not been created'],
    }
  }
  const inspect = dockerCapture(
    [
      'inspect',
      '--format',
      '{{.Config.Image}}|{{index .Config.Labels "com.docker.compose.config-hash"}}|{{.State.Running}}',
      containerId,
    ],
    options,
  )
  if (!inspect.ok) {
    return {
      service,
      status: 'present',
      containerId: containerId.slice(0, 12),
      running: null,
      image: null,
      expectedImage: `guildmoot-${service}:${tag}`,
      wouldRecreate: null,
      reasons: ['docker inspect failed'],
    }
  }
  const [image = '', label = '', state = ''] = inspect.out.split('|')
  const expectedImage = `guildmoot-${service}:${tag}`
  const hashResult = composeCapture(server, tag, ['config', '--hash', service], options)
  const expectedHash = hashResult.ok ? hashResult.out.trim().split(/\s+/).filter(Boolean).pop() : undefined
  const reasons = []
  if (image && image !== expectedImage) reasons.push(`image ${image} differs from ${expectedImage}`)
  if (expectedHash && label !== expectedHash) {
    reasons.push(label ? 'compose configuration changed' : 'container has no compose configuration hash')
  }
  return {
    service,
    status: 'present',
    containerId: containerId.slice(0, 12),
    running: state.trim() === 'true',
    image: image || null,
    expectedImage,
    configHash: label || null,
    expectedConfigHash: expectedHash ?? null,
    wouldRecreate: reasons.length > 0,
    reasons,
  }
}

function envPresence(file, keys) {
  if (!existsSync(file)) return Object.fromEntries(keys.map((key) => [key, false]))
  const values = parseEnv(readFileSync(file, 'utf8'))
  return Object.fromEntries(keys.map((key) => [key, Boolean(values[key])]))
}

function combineWouldRecreate(values) {
  if (values.some((value) => value === true)) return true
  if (values.some((value) => value === null)) return null
  return false
}

export async function planFleet(fleet, arg, options = {}) {
  const tag = imageTagFor(fleet)
  const portFree = options.portFree ?? checkPortFree
  const required = requiredEnvKeys()
  const results = []
  for (const server of selectServers(fleet, arg)) {
    const files = {
      preset: existsSync(join(server.presetDir, 'preset.json')),
      sourcesConfig: existsSync(server.sourcesConfig),
      botEnv: existsSync(server.botEnv),
      sourcesEnv: existsSync(server.sourcesEnv),
    }
    const env = {
      bot: envPresence(server.botEnv, required.bot),
      sources: envPresence(server.sourcesEnv, required.sources),
    }
    const ports = {
      bot: { port: server.botPort, available: Boolean(await portFree(server.botPort)) },
      sources: { port: server.sourcesPort, available: Boolean(await portFree(server.sourcesPort)) },
    }
    const containers = {
      bot: containerPlan(server, tag, 'bot', options),
      sources: containerPlan(server, tag, 'sources', options),
    }
    const reasons = [...containers.bot.reasons, ...containers.sources.reasons]
    results.push({
      name: server.name,
      serverDir: server.serverDir,
      imageTag: tag,
      files,
      env,
      ports,
      containers,
      wouldRecreate: combineWouldRecreate([containers.bot.wouldRecreate, containers.sources.wouldRecreate]),
      reasons,
    })
  }
  return { imageTag: tag, servers: results }
}

export function backupServer(server, tag, options = {}) {
  const results = []
  for (const [service, source] of [
    ['bot', '/app/data/guildmoot.sqlite'],
    ['sources', '/app/data/sources.sqlite'],
  ]) {
    const outcome = composeCapture(
      server,
      tag,
      ['exec', '-T', service, 'bun', 'run', 'backup', `--source=${source}`, '--out=/app/backups', '--keep=14'],
      options,
    )
    if (!outcome.ok) {
      throw new Error(`backup failed for ${server.name} (${service}): ${outcome.message ?? outcome.out}`)
    }
    results.push({ service, output: outcome.out })
  }
  return results
}

export function removeServer(root, name, options = {}) {
  if (!options.yes) throw new Error('rm requires --yes')
  if (options.purgeSecrets && !options.purge) throw new Error('--purge-secrets requires --purge')
  const fleet = loadFleet(root, { root })
  const server = fleet.servers.find((entry) => entry.name === name)
  if (!server) {
    throw new Error(`unknown server "${name}"; known: ${fleet.servers.map((s) => s.name).join(', ')}`)
  }
  const fleetPath = join(root, 'fleet.json')
  const rawFleet = readJson(fleetPath)
  if (!rawFleet.servers || !Object.hasOwn(rawFleet.servers, name)) {
    throw new Error(`fleet.json does not contain ${name}`)
  }

  const warnings = []
  let archivePath = null
  if (options.purge) {
    const tag = imageTagFor(fleet)
    try {
      backupServer(server, tag, options)
    } catch (error) {
      throw new Error(`refusing to purge ${name}: ${error instanceof Error ? error.message : String(error)}`)
    }

    const archivesDir = join(root, 'archives')
    mkdirSync(archivesDir, { recursive: true, mode: 0o700 })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    archivePath = join(archivesDir, `${name}-${stamp}.tar.gz`)
    let suffix = 1
    while (existsSync(archivePath)) {
      archivePath = join(archivesDir, `${name}-${stamp}-${suffix}.tar.gz`)
      suffix += 1
    }
    const relativeToRoot = (path) => {
      const rel = relative(root, path)
      return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : null
    }
    const dirs = [...new Set([server.serverDir, server.dataDir, server.backupDir])].filter((dir) => existsSync(dir))
    const relDirs = dirs.map(relativeToRoot)
    const envFiles = [server.botEnv, server.sourcesEnv]
    const tarArgs = ['-czf', archivePath]
    if (dirs.length === 0) {
      tarArgs.push('-T', '/dev/null')
    } else if (relDirs.every(Boolean)) {
      for (const envFile of envFiles) {
        const rel = relativeToRoot(envFile)
        if (rel) tarArgs.push(`--exclude=${rel}`)
      }
      tarArgs.push('-C', root, ...relDirs)
    } else {
      for (const envFile of envFiles) tarArgs.push(`--exclude=${envFile}`)
      tarArgs.push(...dirs)
    }
    try {
      execFileSync('tar', tarArgs, { stdio: ['ignore', 'pipe', 'pipe'] })
      chmodSync(archivePath, 0o600)
    } catch (error) {
      rmSync(archivePath, { force: true })
      throw new Error(`could not archive ${name}: ${error instanceof Error ? error.message : String(error)}`)
    }

    rmSync(server.dataDir, { recursive: true, force: true })
    rmSync(server.backupDir, { recursive: true, force: true })
    if (options.purgeSecrets) {
      rmSync(server.serverDir, { recursive: true, force: true })
      rmSync(server.botEnv, { force: true })
      rmSync(server.sourcesEnv, { force: true })
    } else if (existsSync(server.serverDir)) {
      const keepPaths = [resolve(server.botEnv), resolve(server.sourcesEnv)]
      for (const entry of readdirSync(server.serverDir, { withFileTypes: true })) {
        const full = resolve(server.serverDir, entry.name)
        const keep =
          keepPaths.includes(full) || (entry.isDirectory() && keepPaths.some((path) => path.startsWith(`${full}/`)))
        if (!keep) rmSync(full, { recursive: true, force: true })
      }
      if (keepPaths.every((path) => !existsSync(path))) rmSync(server.serverDir, { recursive: true, force: true })
    }
  }

  delete rawFleet.servers[name]
  writeJson(fleetPath, rawFleet)
  return {
    name,
    entryRemoved: true,
    archivePath,
    filesRemoved: Boolean(options.purge),
    secretsRemoved: Boolean(options.purge && options.purgeSecrets),
    warnings,
  }
}

function baseCopyFallback(presetOption) {
  const presetDir = resolvePresetDir(presetOption)
  const fallback = {}
  for (const key of ['welcome', 'rules']) {
    const file = join(presetDir, 'copy', `${key}.md`)
    if (existsSync(file)) fallback[key] = readFileSync(file, 'utf8')
  }
  return fallback
}

export async function adoptServer(root, options = {}) {
  const name = options.name
  if (!SERVER_NAME.test(name ?? '')) {
    throw new Error('server name must be lowercase kebab-case, start with a letter, and be at most 40 characters')
  }
  if (!options.tokenEnv) throw new Error('adopt needs --token-env <bot.env>')
  const fleetPath = join(root, 'fleet.json')
  if (!existsSync(fleetPath)) throw new Error(`no fleet.json in ${root}`)
  const fleet = readJson(fleetPath)
  if (fleet.schemaVersion !== 1) throw new Error('fleet.json: schemaVersion must be 1')
  if (!fleet.servers || typeof fleet.servers !== 'object') throw new Error('fleet.json: servers is required')

  const serverDir = join(root, 'servers', name)
  const presetDir = join(serverDir, 'preset')
  const existingPreset = existsSync(join(presetDir, 'preset.json'))
  if (fleet.servers[name] && !options.force) {
    throw new Error(`servers/${name} is already in fleet.json; pass --force to replace the preset`)
  }
  if ((existingPreset || existsSync(serverDir)) && !options.force) {
    throw new Error(`servers/${name} already exists; pass --force to replace the preset`)
  }

  const tokenEnvPath = resolve(options.tokenEnv)
  if (!existsSync(tokenEnvPath)) throw new Error(`token env file not found: ${tokenEnvPath}`)
  const env = parseEnvFile(tokenEnvPath)
  const token = env.DISCORD_TOKEN
  if (!token) throw new Error(`${tokenEnvPath} needs DISCORD_TOKEN`)
  const guildId = options.guildId ?? env.DISCORD_GUILD_ID
  if (!guildId) throw new Error('adopt needs --guild <id> or DISCORD_GUILD_ID in --token-env')
  if (!SNOWFLAKE.test(guildId)) throw new Error('--guild must be a Discord snowflake')
  const repo = options.repo ?? ''
  if (repo && !REPO.test(repo)) throw new Error('--repo must look like owner/name')

  const fallback = baseCopyFallback(options.preset)
  const tempRoot = mkdtempSync(join(tmpdir(), 'guildmoot-adopt-'))
  const exportTarget = join(tempRoot, 'preset')
  try {
    let exported
    try {
      const result = await exportGuild({
        token,
        guildId,
        target: exportTarget,
        force: true,
        fetchImpl: options.fetchImpl,
        copyFallback: fallback,
      })
      exported = result.preset
    } catch (error) {
      throw new Error(`could not export guild ${guildId}: ${error instanceof Error ? error.message : String(error)}`)
    }
    exported.id = name
    writeJson(join(exportTarget, 'preset.json'), exported)

    const exportRoot = resolve(exportTarget)
    const validation = validatePreset(exported, {
      readCopy: (relativePath) => {
        const target = resolve(exportTarget, relativePath)
        if (!target.startsWith(`${exportRoot}/`) || !existsSync(target) || !statSync(target).isFile()) return null
        return readFileSync(target, 'utf8')
      },
    })
    if (validation.errors.length > 0) {
      throw new Error(`exported preset is not valid:\n  - ${validation.errors.join('\n  - ')}`)
    }

    const fleetForPorts = {
      ...fleet,
      servers: Object.fromEntries(Object.entries(fleet.servers).filter(([key]) => key !== name)),
    }
    const existingEntry = fleet.servers[name]
    let ports
    if (existingEntry && !options.ports) {
      const valid =
        Number.isInteger(existingEntry.botPort) &&
        Number.isInteger(existingEntry.sourcesPort) &&
        existingEntry.botPort >= 1 &&
        existingEntry.botPort <= 65535 &&
        existingEntry.sourcesPort >= 1 &&
        existingEntry.sourcesPort <= 65535 &&
        existingEntry.botPort !== existingEntry.sourcesPort
      ports = valid ? [existingEntry.botPort, existingEntry.sourcesPort] : choosePorts(fleetForPorts)
    } else {
      ports = choosePorts(fleetForPorts, options.ports)
    }

    const sourcesPath = join(serverDir, 'sources.json')
    const botEnvPath = join(serverDir, 'bot.env')
    const sourcesEnvPath = join(serverDir, 'sources.env')
    const sourcesExists = existsSync(sourcesPath)
    const botEnvExists = existsSync(botEnvPath)
    const sourcesEnvExists = existsSync(sourcesEnvPath)
    const status = (exists) => {
      if (exists) return 'kept existing'
      return options.dryRun ? 'would write' : 'written'
    }
    const presetStatus = options.dryRun
      ? existingPreset
        ? 'would replace'
        : 'would write'
      : existingPreset
        ? 'replaced'
        : 'written'

    const result = {
      name,
      guildId,
      dryRun: Boolean(options.dryRun),
      serverDir,
      presetDir,
      ports,
      summary: {
        channels: Array.isArray(exported.channels) ? exported.channels.length : 0,
        roles: Array.isArray(exported.roles) ? exported.roles.length : 0,
        automod: Array.isArray(exported.automod?.rules) ? exported.automod.rules.length : 0,
        copy: isObject(exported.copy) ? Object.keys(exported.copy).length : 0,
      },
      files: {
        preset: presetStatus,
        sourcesConfig: status(sourcesExists),
        botEnv: status(botEnvExists),
        sourcesEnv: status(sourcesEnvExists),
      },
      errors: [],
      warnings: validation.warnings,
    }
    if (options.dryRun) return result

    mkdirSync(serverDir, { recursive: true })
    rmSync(presetDir, { recursive: true, force: true })
    cpSync(exportTarget, presetDir, { recursive: true, force: true })

    if (!sourcesExists) {
      writeJson(sourcesPath, sourcesConfig(exported, { ...options, repo }))
    }

    if (!botEnvExists || !sourcesEnvExists) {
      const existingBot = botEnvExists ? parseEnv(readFileSync(botEnvPath, 'utf8')) : {}
      const existingSources = sourcesEnvExists ? parseEnv(readFileSync(sourcesEnvPath, 'utf8')) : {}
      const announceToken = existingBot.ANNOUNCE_TOKEN ?? existingSources.ANNOUNCE_TOKEN ?? randomToken()
      const adminToken = existingBot.SOURCES_ADMIN_TOKEN ?? existingSources.ADMIN_TOKEN ?? randomToken()
      const sourceUrl = options.sourceUrl ?? (repo ? `https://github.com/${repo}` : '')
      if (!botEnvExists) {
        writePrivateFile(
          botEnvPath,
          [
            '# Discord application. Created by fleet adopt.',
            `DISCORD_TOKEN=${token}`,
            `DISCORD_GUILD_ID=${guildId}`,
            `DISCORD_CLIENT_ID=${env.DISCORD_CLIENT_ID ?? ''}`,
            '',
            '# Generated local control-API tokens. This file is gitignored.',
            `ANNOUNCE_TOKEN=${announceToken}`,
            `SOURCES_ADMIN_TOKEN=${adminToken}`,
            '',
            '# Optional project metadata',
            `SOURCE_URL=${sourceUrl}`,
            `ISSUE_DEFAULT_REPO=${repo}`,
            `OWNER_DISCORD_IDS=${env.OWNER_DISCORD_IDS ?? ''}`,
            '',
            '# Runtime',
            'LOG_LEVEL=info',
            'REGISTER_COMMANDS=true',
            'MODERATION_ENABLED=true',
            'HONEYPOT_TIMEOUT_MINUTES=60',
            'JOIN_ALERTS_ENABLED=false',
            'HELP_NUDGE_ENABLED=true',
            'HELP_NUDGE_HOURS=48',
            'HTTP_ENABLED=true',
            '',
          ].join('\n'),
        )
      }
      if (!sourcesEnvExists) {
        writePrivateFile(
          sourcesEnvPath,
          [
            '# Must match ANNOUNCE_TOKEN in bot.env',
            `ANNOUNCE_TOKEN=${existingBot.ANNOUNCE_TOKEN ?? announceToken}`,
            '# Must match SOURCES_ADMIN_TOKEN in bot.env',
            `ADMIN_TOKEN=${existingBot.SOURCES_ADMIN_TOKEN ?? adminToken}`,
            '',
            'GITHUB_TOKEN=',
            'GITHUB_ISSUE_TOKEN=',
            `ISSUE_REPOS=${repo}`,
            'LOG_LEVEL=info',
            '',
          ].join('\n'),
        )
      }
    }

    fleet.servers[name] = { botPort: ports[0], sourcesPort: ports[1] }
    writeJson(fleetPath, fleet)
    mkdirSync(join(root, 'data', name, 'bot'), { recursive: true })
    mkdirSync(join(root, 'data', name, 'sources'), { recursive: true })
    mkdirSync(join(root, 'backups', name), { recursive: true })
    return result
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

function commandNew(root, options) {
  const result = newServer(root, options)
  console.log(`created ${result.name} at ${result.serverDir}`)
  console.log(`  bot port ${result.ports[0]}, sources port ${result.ports[1]}`)
  console.log(`  preset: servers/${result.name}/preset (from ${options.preset ?? 'oss-project'})`)
  console.log(
    `  sources: servers/${result.name}/sources.json ${result.sourcesCreated ? '(written)' : '(kept existing)'}`,
  )
  console.log(
    `  secrets: bot.env ${result.botEnvCreated ? '(new)' : '(kept existing)'}, sources.env ${result.sourcesEnvCreated ? '(new)' : '(kept existing)'}`,
  )
  for (const warning of result.warnings) console.log(`  warn  ${warning}`)
  for (const error of result.errors) console.log(`  ERROR ${error}`)
  console.log(`
next steps:
  1. Create a Discord application and put its token in servers/${result.name}/bot.env (DISCORD_TOKEN, DISCORD_CLIENT_ID).
  2. Create the server in Discord as its owner, enable Community, invite the bot, and set DISCORD_GUILD_ID.
  3. Fill GITHUB_TOKEN in sources.env if you want higher GitHub polling limits.
  4. Check that ${result.ports[0]} and ${result.ports[1]} are free on the host.
  5. node fleet/cli.mjs --root ${root} validate ${result.name}
  6. node fleet/cli.mjs --root ${root} build
  7. node fleet/cli.mjs --root ${root} setup ${result.name}   # first install
  8. node fleet/cli.mjs --root ${root} apply ${result.name}`)
  if (result.errors.length > 0) process.exitCode = 1
}
export function selectServers(fleet, arg) {
  if (!arg || arg === 'all') return fleet.servers
  const server = fleet.servers.find((entry) => entry.name === arg)
  if (!server) throw new Error(`unknown server "${arg}"; known: ${fleet.servers.map((s) => s.name).join(', ')}`)
  return [server]
}

async function commandAdopt(root, options) {
  const result = await adoptServer(root, options)
  console.log(`${result.dryRun ? 'adopt dry run' : 'adopted'} ${result.name} (guild ${result.guildId})`)
  console.log(`  ports: bot ${result.ports[0]}, sources ${result.ports[1]}`)
  console.log(
    `  exported: channels ${result.summary.channels}, roles ${result.summary.roles}, automod ${result.summary.automod}, copy ${result.summary.copy}`,
  )
  console.log(`  preset: servers/${result.name}/preset ${result.files.preset}`)
  console.log(`  sources: servers/${result.name}/sources.json ${result.files.sourcesConfig}`)
  console.log(`  secrets: bot.env ${result.files.botEnv}, sources.env ${result.files.sourcesEnv} (values never shown)`)
  for (const warning of result.warnings) console.log(`  warn  ${warning}`)
  if (result.dryRun) console.log('  dry run: no files were written')
  console.log(`
next steps:
  1. Review servers/${result.name}/preset/preset.json and copy/ before applying; the export mirrors the live server.
  2. node fleet/cli.mjs --root ${root} validate ${result.name}
  3. node fleet/cli.mjs --root ${root} build
  4. node fleet/cli.mjs --root ${root} setup ${result.name}
  5. node fleet/cli.mjs --root ${root} apply ${result.name}`)
}

async function commandPlan(fleet, arg, options) {
  const plan = await planFleet(fleet, arg, { docker: options.docker, portFree: options.portFree })
  if (options.json) {
    console.log(JSON.stringify(plan, null, 2))
    return
  }
  console.log(`image tag: ${plan.imageTag}`)
  const tri = (value) => (value === true ? 'yes' : value === false ? 'no' : 'unknown (docker unavailable)')
  for (const item of plan.servers) {
    console.log(`\n${item.name}`)
    console.log(
      `  files: preset ${item.files.preset ? 'present' : 'missing'}, sources.json ${item.files.sourcesConfig ? 'present' : 'missing'}, bot.env ${item.files.botEnv ? 'present' : 'missing'}, sources.env ${item.files.sourcesEnv ? 'present' : 'missing'}`,
    )
    const envLine = (values) =>
      Object.entries(values)
        .map(([key, present]) => `${key}=${present ? 'set (masked)' : 'missing'}`)
        .join(', ')
    console.log(`  env bot: ${envLine(item.env.bot)}`)
    console.log(`  env sources: ${envLine(item.env.sources)}`)
    console.log(
      `  ports: bot :${item.ports.bot.port} ${item.ports.bot.available ? 'available' : 'in use'}, sources :${item.ports.sources.port} ${item.ports.sources.available ? 'available' : 'in use'}`,
    )
    const containerLine = (container) =>
      container.status === 'present'
        ? `${container.running ? 'running' : 'stopped'} (${container.image ?? 'unknown image'})`
        : container.status
    console.log(
      `  containers: bot ${containerLine(item.containers.bot)}, sources ${containerLine(item.containers.sources)}`,
    )
    console.log(`  would recreate: ${tri(item.wouldRecreate)}`)
    for (const reason of item.reasons) console.log(`    reason: ${reason}`)
  }
}

function commandRotate(fleet, name) {
  if (!name || name === 'all') throw new Error('rotate-tokens needs one server name')
  const server = selectServers(fleet, name)[0]
  const result = rotateTokens(server)
  console.log(`rotated tokens for ${result.name} (files updated with 0600 permissions):`)
  console.log(`  ANNOUNCE_TOKEN ${result.masked.announceToken}`)
  console.log(`  SOURCES_ADMIN_TOKEN / ADMIN_TOKEN ${result.masked.adminToken}`)
  console.log(
    `  restart both containers to pick up the new tokens: node fleet/cli.mjs --root ${fleet.root} apply ${result.name}`,
  )
}

function commandRm(root, name, options) {
  if (!name) throw new Error('rm needs a server name')
  const result = removeServer(root, name, options)
  console.log(`removed ${result.name} from fleet.json`)
  if (result.archivePath) console.log(`  archive: ${result.archivePath} (0600)`)
  if (result.filesRemoved) console.log('  removed preset, sources.json, data, and backups')
  if (result.secretsRemoved) console.log('  removed env files (--purge-secrets)')
  else if (result.filesRemoved) console.log('  env files kept; pass --purge-secrets to delete them')
}

function commandUpgrade(fleet, arg, options = {}) {
  const servers = selectServers(fleet, arg)
  const apply = Boolean(options.apply)
  const results = []
  let failed = false
  for (const server of servers) {
    const sidecar = readSourceSidecar(server.presetDir)
    if (!sidecar) {
      throw new Error(
        `${server.name}: preset has no ${SIDECAR_NAME}; create the server with fleet new or add the sidecar first`,
      )
    }
    const sourceId = options.source ?? sidecar.source ?? sidecar.sourcePreset
    if (!sourceId) throw new Error(`${server.name}: no source preset recorded in ${SIDECAR_NAME}`)
    const sourceDir = resolvePresetDir(sourceId)
    const plan = planUpgrade({
      localDir: server.presetDir,
      sourceDir,
      sidecar,
      sourceId,
      sourceVersion: sidecar.sourceVersion,
    })
    plan.sourcePath = presetReference(sourceDir).sourcePath
    const blocked = plan.conflicts.length > 0 || plan.validationErrors.length > 0
    const applied = apply && !blocked
    if (blocked) failed = true
    if (applied) applyUpgrade(plan, { localId: server.name })
    results.push({
      name: server.name,
      sourceId,
      applied,
      blocked,
      conflicts: plan.conflicts,
      validationErrors: plan.validationErrors,
      changes: plan.changes,
    })
    if (!options.json) {
      console.log(`\n${formatUpgradeReport(plan, server.name)}${applied ? '\n  applied' : ''}`)
    }
  }
  if (options.json) {
    console.log(JSON.stringify({ ok: !failed, servers: results }, null, 2))
  }
  if (failed) process.exitCode = 1
  return !failed
}

function commandValidate(fleet, arg, options = {}) {
  const requireSecrets = Boolean(options.requireSecrets || options.strict)
  const results = []
  let errors = 0
  let warnings = 0
  for (const server of selectServers(fleet, arg)) {
    const result = validateServer(server, { requireSecrets, strict: Boolean(options.strict) })
    errors += result.errors.length
    warnings += result.warnings.length
    results.push({ name: server.name, errors: result.errors, warnings: result.warnings })
    if (!options.json) {
      console.log(`\n${server.name}`)
      for (const error of result.errors) console.log(`  ERROR ${error}`)
      for (const warning of result.warnings) console.log(`  warn  ${warning}`)
      if (result.errors.length === 0 && result.warnings.length === 0) console.log('  ok')
    }
  }
  if (options.json) {
    console.log(JSON.stringify({ ok: errors === 0, totals: { errors, warnings }, servers: results }, null, 2))
  }
  if (errors > 0) process.exitCode = 1
  return errors === 0
}

function commandBuild(fleet, options) {
  const expected = fleet.guildmootRef
  const current = gitRef(kitRoot)
  const matches = expected && current ? current.startsWith(expected) || expected.startsWith(current) : true
  if (expected && current && !matches && !options.force) {
    console.error(`fleet.json pins guildmoot ${expected}, this checkout is ${current}. Pass --force to build anyway.`)
    process.exitCode = 1
    return
  }
  const tag = imageTagFor(fleet)
  console.log(`building guildmoot images as ${tag} from ${kitRoot}`)
  run('docker', ['build', '-f', join(kitRoot, 'reference', 'Dockerfile'), '-t', `guildmoot-bot:${tag}`, kitRoot])
  run('docker', ['build', '-f', join(kitRoot, 'sources', 'Dockerfile'), '-t', `guildmoot-sources:${tag}`, kitRoot])
  console.log(`built guildmoot-bot:${tag} and guildmoot-sources:${tag}`)
}

async function commandApply(fleet, arg, options) {
  const tag = imageTagFor(fleet)
  const servers = selectServers(fleet, arg)
  const validationErrors = []
  for (const server of servers) {
    const result = validateServer(server, { requireSecrets: true, strict: true })
    validationErrors.push(...result.errors)
  }
  if (validationErrors.length > 0) {
    for (const error of validationErrors) console.error(`  ERROR ${error}`)
    console.error('apply aborted: validation failed')
    process.exitCode = 1
    return
  }
  for (const server of servers) {
    console.log(`\napplying ${server.name} (bot :${server.botPort}, sources :${server.sourcesPort})`)
    mkdirSync(join(server.dataDir, 'bot'), { recursive: true })
    mkdirSync(join(server.dataDir, 'sources'), { recursive: true })
    mkdirSync(server.backupDir, { recursive: true })
    compose(server, tag, ['up', '-d'], { docker: options.docker })
    if (!(options.noHealth ?? options['no-health'])) {
      const botOk = await health(server.botPort, 'bot')
      const sourcesOk = await health(server.sourcesPort, 'sources')
      if (!botOk || !sourcesOk) process.exitCode = 1
    }
  }
}

async function commandStatus(fleet, arg) {
  for (const server of selectServers(fleet, arg)) {
    const tag = imageTagFor(fleet)
    console.log(`\n${server.name}`)
    compose(server, tag, ['ps'])
    await health(server.botPort, 'bot')
    await health(server.sourcesPort, 'sources')
  }
}

function commandBackup(fleet, arg, options = {}) {
  for (const server of selectServers(fleet, arg)) {
    const tag = imageTagFor(fleet)
    console.log(`\nbacking up ${server.name} into ${server.backupDir}`)
    for (const result of backupServer(server, tag, { docker: options.docker })) {
      if (result.output) console.log(result.output)
    }
  }
}

export function oneOffRunArgs(script, user) {
  return ['run', '--rm', '--no-deps', ...(user ? ['--user', user] : []), 'bot', 'bun', 'run', script]
}

function commandOneOff(fleet, arg, script, options = {}) {
  const user =
    typeof process.getuid === 'function' && typeof process.getgid === 'function'
      ? `${process.getuid()}:${process.getgid()}`
      : undefined
  const tag = imageTagFor(fleet)
  for (const server of selectServers(fleet, arg)) {
    const refusal = guardOneOffRun(server, script, tag, { force: options.force, docker: options.docker })
    if (refusal) {
      console.error(`\n${refusal}`)
      process.exitCode = 1
      continue
    }
    console.log(`\n${script} for ${server.name} (one-off container, no deps)`)
    compose(server, tag, oneOffRunArgs(script, user), { docker: options.docker })
  }
}

function commandDown(fleet, arg) {
  for (const server of selectServers(fleet, arg)) {
    console.log(`stopping ${server.name} (volumes are kept)`)
    compose(server, imageTagFor(fleet), ['down'])
  }
}

function commandLogs(fleet, name, service = 'bot') {
  const server = selectServers(fleet, name)[0]
  compose(server, imageTagFor(fleet), ['logs', '--tail=120', service])
}

function parseArgs(argv) {
  const options = { _: [] }
  const valueOptions = new Set([
    'root',
    'preset',
    'name',
    'display-name',
    'description',
    'guild-id',
    'client-id',
    'owner-id',
    'repo',
    'branch',
    'source-url',
    'ports',
    'token-env',
    'guild',
    'source',
  ])
  const camel = (value) => value.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--help' || value === '-h') {
      options.help = true
      continue
    }
    if (!value.startsWith('--')) {
      options._.push(value)
      continue
    }
    const equals = value.indexOf('=')
    const key = equals === -1 ? value.slice(2) : value.slice(2, equals)
    if (valueOptions.has(key)) {
      const next = equals === -1 ? argv[++index] : value.slice(equals + 1)
      if (next === undefined) throw new Error(`--${key} needs a value`)
      options[camel(key)] = next
    } else {
      options[camel(key)] = true
    }
  }
  return options
}

function usage() {
  console.log(`guildmoot fleet

  node fleet/cli.mjs --root <fleet> new <server> [options]
  node fleet/cli.mjs --root <fleet> adopt <server> --token-env <bot.env> [options]
  node fleet/cli.mjs --root <fleet> validate [all|<server>] [--require-secrets|--strict] [--json]
  node fleet/cli.mjs --root <fleet> plan [all|<server>] [--json]
  node fleet/cli.mjs --root <fleet> upgrade [all|<server>] [--source <preset>] [--check|--apply] [--json]
  node fleet/cli.mjs --root <fleet> build
  node fleet/cli.mjs --root <fleet> apply [all|<server>] [--no-health]
  node fleet/cli.mjs --root <fleet> status [all|<server>]
  node fleet/cli.mjs --root <fleet> backup [all|<server>]
  node fleet/cli.mjs --root <fleet> doctor [all|<server>] [--force]
  node fleet/cli.mjs --root <fleet> setup [all|<server>] [--force]
  node fleet/cli.mjs --root <fleet> rotate-tokens <server>
  node fleet/cli.mjs --root <fleet> rm <server> [--purge [--purge-secrets]] --yes
  node fleet/cli.mjs --root <fleet> logs <server> [bot|sources]
  node fleet/cli.mjs --root <fleet> down [all|<server>]

new options:
  --preset <id|path>        preset to copy (default oss-project)
  --name <display name>     replace the preset name and [PROJECT] in copy
  --description <text>      replace the preset description
  --repo <owner/name>       add a GitHub source and weekly digest
  --guild-id <id>           write DISCORD_GUILD_ID
  --client-id <id>          write DISCORD_CLIENT_ID
  --owner-id <id>           write OWNER_DISCORD_IDS
  --source-url <url>        public project URL for /about
  --ports <bot,sources>     override the next free 88xx pair
  --force                   replace the preset and fleet entry, keep secrets
  --force-config            replace sources.json as well

adopt options:
  --token-env <bot.env>     env file holding DISCORD_TOKEN (and optionally DISCORD_GUILD_ID)
  --guild <id>              live guild to export (overrides DISCORD_GUILD_ID)
  --preset <id|path>        base preset for copy fallbacks (default oss-project)
  --repo <owner/name>       add a GitHub source and weekly digest
  --dry-run                 export and validate without writing the fleet
  --force                   replace an existing preset and fleet entry, keep secrets

lifecycle safety:
  setup/doctor refuse while the bot container is running unless --force is passed.
  rm requires --yes; --purge backs up then archives config/data/backups into archives/.
  Env files are kept by --purge; add --purge-secrets explicitly to delete them.
`)
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv)
  if (options.help || options._.length === 0) {
    usage()
    return
  }
  const [command, target, extra] = options._
  if (!options.root) throw new Error('pass --root <fleet directory>')
  const root = resolve(options.root)
  if (command === 'new') {
    if (!target) throw new Error('new needs a server name')
    const displayName = options.displayName ?? options.name
    commandNew(root, { ...options, name: target, displayName })
    return
  }
  if (command === 'adopt') {
    if (!target) throw new Error('adopt needs a server name')
    if (!options.tokenEnv) throw new Error('adopt needs --token-env <bot.env>')
    await commandAdopt(root, { ...options, name: target, guildId: options.guild ?? options.guildId })
    return
  }
  if (command === 'rm') {
    if (!target) throw new Error('rm needs a server name')
    commandRm(root, target, options)
    return
  }
  const fleet = loadFleet(root, { root })

  switch (command) {
    case 'validate':
      commandValidate(fleet, target, options)
      break
    case 'plan':
      await commandPlan(fleet, target, options)
      break
    case 'upgrade':
      commandUpgrade(fleet, target, options)
      break
    case 'build':
      commandBuild(fleet, options)
      break
    case 'apply':
      await commandApply(fleet, target, options)
      break
    case 'status':
      await commandStatus(fleet, target)
      break
    case 'backup':
      commandBackup(fleet, target, options)
      break
    case 'rotate-tokens':
      commandRotate(fleet, target)
      break
    case 'doctor':
      commandOneOff(fleet, target, 'doctor', options)
      break
    case 'setup':
      commandOneOff(fleet, target, 'setup', options)
      break
    case 'logs':
      commandLogs(fleet, target, extra)
      break
    case 'down':
      commandDown(fleet, target)
      break
    default:
      usage()
      process.exitCode = 1
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
