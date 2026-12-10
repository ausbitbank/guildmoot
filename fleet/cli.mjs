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
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { validatePreset } from '../scripts/lib/validate.mjs'

const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const composeFile = join(kitRoot, 'fleet', 'compose.yml')
const INTERNAL_BOT_PORT = 8796
const INTERNAL_SOURCES_PORT = 8797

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

function commandOneOff(fleet, arg, script) {
  for (const server of selectServers(fleet, arg)) {
    console.log(`\n${script} for ${server.name} (one-off container, no deps)`)
    compose(server, imageTagFor(fleet), ['run', '--rm', '--no-deps', 'bot', 'bun', 'run', script])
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
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--root') options.root = argv[++index]
    else if (value.startsWith('--root=')) options.root = value.slice(7)
    else if (value === '--force') options.force = true
    else if (value === '--no-health') options['no-health'] = true
    else if (value === '--help' || value === '-h') options.help = true
    else options._.push(value)
  }
  return options
}

function usage() {
  console.log(`guildmoot fleet

  node fleet/cli.mjs --root <fleet> validate [all|<server>]
  node fleet/cli.mjs --root <fleet> build
  node fleet/cli.mjs --root <fleet> apply [all|<server>]
  node fleet/cli.mjs --root <fleet> status [all|<server>]
  node fleet/cli.mjs --root <fleet> backup [all|<server>]
  node fleet/cli.mjs --root <fleet> doctor [all|<server>]
  node fleet/cli.mjs --root <fleet> setup [all|<server>]
  node fleet/cli.mjs --root <fleet> logs <server> [bot|sources]
  node fleet/cli.mjs --root <fleet> down [all|<server>]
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
  const fleet = loadFleet(resolve(options.root), { root: resolve(options.root) })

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
