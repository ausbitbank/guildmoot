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
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { validatePreset } from '../scripts/lib/validate.mjs'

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
  if (!existsSync(server.sourcesConfig)) problems.push(`${server.name}: missing sources config at ${server.sourcesConfig}`)
  for (const file of [server.botEnv, server.sourcesEnv]) {
    if (!existsSync(file)) problems.push(`${server.name}: missing env file ${file}`)
  }
  return problems
}

export function validateServer(server) {
  const errors = []
  const warnings = []
  const presetPath = join(server.presetDir, 'preset.json')
  if (!existsSync(presetPath)) return { errors: [`${server.name}: missing ${presetPath}`], warnings }

  const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
  const readCopy = (relative) => {
    const path = resolve(server.presetDir, relative)
    if (!path.startsWith(resolve(server.presetDir) + '/') || !existsSync(path) || !statSync(path).isFile()) {
      return null
    }
    return readFileSync(path, 'utf8')
  }
  const result = validatePreset(preset, { readCopy })
  errors.push(...result.errors.map((error) => `${server.name}: ${error}`))
  warnings.push(...result.warnings.map((warning) => `${server.name}: ${warning}`))
  errors.push(...checkSecrets(server))

  const channelKeys = new Set((preset.channels ?? []).map((channel) => channel.key))
  try {
    const sources = JSON.parse(readFileSync(server.sourcesConfig, 'utf8'))
    const http = sources.http ?? {}
    if (http.port !== undefined && http.port !== INTERNAL_SOURCES_PORT) {
      errors.push(`${server.name}: sources.http.port must be ${INTERNAL_SOURCES_PORT} inside the fleet, found ${http.port}`)
    }
    if (http.host !== undefined) {
      warnings.push(`${server.name}: remove sources.http.host; the fleet sets HTTP_HOST=0.0.0.0`)
    }
    if (sources.bot?.url !== undefined) {
      warnings.push(`${server.name}: remove sources.bot.url; the fleet sets GUILDMOOT_URL`)
    }
    if (sources.bot?.token !== '${ANNOUNCE_TOKEN}') {
      warnings.push(`${server.name}: sources.bot.token should be "\${ANNOUNCE_TOKEN}"`)
    }
    for (const source of sources.sources ?? []) {
      if (source.channelKey && !channelKeys.has(source.channelKey)) {
        errors.push(`${server.name}: source "${source.id}" posts to unknown channel key "${source.channelKey}"`)
      }
    }
    for (const digest of sources.digests ?? []) {
      if (digest.channelKey && !channelKeys.has(digest.channelKey)) {
        errors.push(`${server.name}: digest "${digest.id}" posts to unknown channel key "${digest.channelKey}"`)
      }
    }
  } catch (error) {
    errors.push(`${server.name}: sources config is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }

  return { errors, warnings }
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

function compose(server, tag, args, options = {}) {
  return run(
    'docker',
    ['compose', '-p', `guildmoot-${server.name}`, '-f', composeFile, ...args],
    { cwd: fleetRootFor(server), env: { ...process.env, ...composeEnv(server, tag) }, ...options },
  )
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
  return (
    channels.find((channel) => channel.key === preferred)?.key ??
    channels.find(predicate)?.key ??
    channels[0]?.key
  )
}

function sourcesConfig(preset, options) {
  const announcementKey = channelKey(preset, 'announcements', (channel) => channel.type === 'announcement')
  const generalKey = channelKey(
    preset,
    'general',
    (channel) => channel.type === 'text' && channel.access === 'open',
  )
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

function replaceInDirectory(directory, replacements) {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const target = join(directory, entry.name)
    if (entry.isDirectory()) replaceInDirectory(target, replacements)
    else if (entry.isFile() && entry.name.endsWith('.md')) {
      let content = readFileSync(target, 'utf8')
      for (const [from, to] of replacements) content = content.split(from).join(to)
      writeFileSync(target, content)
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
  replaceInDirectory(join(presetDir, 'copy'), [
    ['[PROJECT]', displayName],
    ['[PROJECT NAME]', displayName],
  ])

  const sourcesPath = join(serverDir, 'sources.json')
  const sourcesCreated = !existsSync(sourcesPath) || Boolean(options['force-config'])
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

function commandNew(root, options) {
  const result = newServer(root, options)
  console.log(`created ${result.name} at ${result.serverDir}`)
  console.log(`  bot port ${result.ports[0]}, sources port ${result.ports[1]}`)
  console.log(`  preset: servers/${result.name}/preset (from ${options.preset ?? 'oss-project'})`)
  console.log(`  sources: servers/${result.name}/sources.json ${result.sourcesCreated ? '(written)' : '(kept existing)'}`)
  console.log(`  secrets: bot.env ${result.botEnvCreated ? '(new)' : '(kept existing)'}, sources.env ${result.sourcesEnvCreated ? '(new)' : '(kept existing)'}`)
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

function commandValidate(fleet, arg) {
  let errors = 0
  for (const server of selectServers(fleet, arg)) {
    const result = validateServer(server)
    errors += result.errors.length
    console.log(`\n${server.name}`)
    for (const error of result.errors) console.log(`  ERROR ${error}`)
    for (const warning of result.warnings) console.log(`  warn  ${warning}`)
    if (result.errors.length === 0 && result.warnings.length === 0) console.log('  ok')
  }
  const pathProblems = fleet.servers.flatMap(checkServerPaths)
  for (const problem of pathProblems) console.log(`  warn  ${problem}`)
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
  for (const server of servers) {
    const missing = checkServerPaths(server)
    if (missing.length > 0) {
      for (const problem of missing) console.error(`  ${problem}`)
      process.exitCode = 1
      continue
    }
    console.log(`\napplying ${server.name} (bot :${server.botPort}, sources :${server.sourcesPort})`)
    mkdirSync(join(server.dataDir, 'bot'), { recursive: true })
    mkdirSync(join(server.dataDir, 'sources'), { recursive: true })
    mkdirSync(server.backupDir, { recursive: true })
    compose(server, tag, ['up', '-d'])
    if (!options['no-health']) {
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

function commandBackup(fleet, arg) {
  for (const server of selectServers(fleet, arg)) {
    const tag = imageTagFor(fleet)
    console.log(`\nbacking up ${server.name} into ${server.backupDir}`)
    compose(server, tag, [
      'exec', '-T', 'bot', 'bun', 'run', 'backup',
      '--source=/app/data/guildmoot.sqlite', '--out=/app/backups', '--keep=14',
    ])
    compose(server, tag, [
      'exec', '-T', 'sources', 'bun', 'run', 'backup',
      '--source=/app/data/sources.sqlite', '--out=/app/backups', '--keep=14',
    ])
  }
}

export function oneOffRunArgs(script, user) {
  return ['run', '--rm', '--no-deps', ...(user ? ['--user', user] : []), 'bot', 'bun', 'run', script]
}

function commandOneOff(fleet, arg, script) {
  const user = typeof process.getuid === 'function' && typeof process.getgid === 'function'
    ? `${process.getuid()}:${process.getgid()}`
    : undefined
  for (const server of selectServers(fleet, arg)) {
    console.log(`\n${script} for ${server.name} (one-off container, no deps)`)
    compose(server, imageTagFor(fleet), oneOffRunArgs(script, user))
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
      options[key] = true
    }
  }
  return options
}

function usage() {
  console.log(`guildmoot fleet

  node fleet/cli.mjs --root <fleet> new <server> [options]
  node fleet/cli.mjs --root <fleet> validate [all|<server>]
  node fleet/cli.mjs --root <fleet> build
  node fleet/cli.mjs --root <fleet> apply [all|<server>]
  node fleet/cli.mjs --root <fleet> status [all|<server>]
  node fleet/cli.mjs --root <fleet> backup [all|<server>]
  node fleet/cli.mjs --root <fleet> doctor [all|<server>]
  node fleet/cli.mjs --root <fleet> setup [all|<server>]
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
  const fleet = loadFleet(root, { root })

  switch (command) {
    case 'validate':
      commandValidate(fleet, target)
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
      commandBackup(fleet, target)
      break
    case 'doctor':
      commandOneOff(fleet, target, 'doctor')
      break
    case 'setup':
      commandOneOff(fleet, target, 'setup')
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
