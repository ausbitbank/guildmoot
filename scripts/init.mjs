#!/usr/bin/env node
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

export function slugify(value) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'project'
}

export function buildEnv(template, options) {
  let env = template
    .replace(/^DISCORD_GUILD_ID=.*$/m, `DISCORD_GUILD_ID=${options.guildId}`)
    .replace(/^PRESET_PATH=.*$/m, `PRESET_PATH=${options.presetPath}`)
    .replace(/^SOURCE_URL=.*$/m, `SOURCE_URL=${options.sourceUrl ?? ''}`)
  if (options.token) env = env.replace(/^DISCORD_TOKEN=.*$/m, `DISCORD_TOKEN=${options.token}`)
  return env
}

export function copyPresetToLocal(preset, name, force = false) {
  const sourceDir = join(root, 'presets', preset)
  if (!existsSync(sourceDir)) throw new Error(`Unknown preset "${preset}"`)
  const slug = slugify(name || preset)
  const id = `local-${slug}`
  const targetDir = join(root, 'presets', id)
  if (existsSync(targetDir) && !force) throw new Error(`Preset folder already exists: presets/${id}`)
  cpSync(sourceDir, targetDir, { recursive: true, force })
  const presetPath = join(targetDir, 'preset.json')
  const json = JSON.parse(readFileSync(presetPath, 'utf8'))
  json.id = id
  json.name = name || json.name
  writeFileSync(presetPath, `${JSON.stringify(json, null, 2)}\n`)
  return `presets/${id}/preset.json`
}

function listPresets() {
  return readdirSync(join(root, 'presets'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('local-'))
    .map((entry) => entry.name)
    .sort()
}

function parseArgs(argv) {
  const args = { force: false, withSources: false, yes: false }
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]
    if (value === '--force') args.force = true
    else if (value === '--with-sources') args.withSources = true
    else if (value === '--local') args.local = true
    else if (value === '--yes' || value === '-y') args.yes = true
    else if (value.startsWith('--preset=')) args.preset = value.slice(9)
    else if (value.startsWith('--guild-id=')) args.guildId = value.slice(11)
    else if (value.startsWith('--name=')) args.name = value.slice(7)
    else if (value.startsWith('--source-url=')) args.sourceUrl = value.slice(13)
    else if (value === '--preset') args.preset = argv[++i]
    else if (value === '--guild-id') args.guildId = argv[++i]
    else if (value === '--name') args.name = argv[++i]
    else if (value === '--source-url') args.sourceUrl = argv[++i]
    else if (value === '--help' || value === '-h') args.help = true
  }
  return args
}

function usage() {
  output.write(`Guildwright init

Writes reference/.env and optionally creates a private preset copy.

Usage:
  npm run init
  npm run init -- --preset oss-project --guild-id <server-id> --local --name "My Project"
  npm run init -- --preset creator-community --guild-id <server-id> --with-sources --yes

Options:
  --preset <id>       Preset folder name (default: ask or oss-project)
  --guild-id <id>     Discord server ID
  --name <name>       Project name for a private local preset
  --source-url <url>  Optional /about link
  --local             Copy the preset to presets/local-<slug>/
  --with-sources      Create sources/sources.json and sources/.env if missing
  --force             Replace existing env/config files
  --yes, -y           Do not prompt

The token is read from DISCORD_TOKEN in the environment, or you can edit
reference/.env afterwards. The wizard never asks for it.
`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }
  const presets = listPresets()
  const rl = args.yes ? null : createInterface({ input, output })

  try {
    if (!args.preset && rl) {
      output.write('Choose a preset:\n')
      presets.forEach((preset, index) => output.write(`  ${index + 1}. ${preset}\n`))
      const answer = (await rl.question('Preset name or number: ')).trim()
      const byNumber = Number.parseInt(answer, 10)
      args.preset = Number.isInteger(byNumber) && byNumber >= 1 ? presets[byNumber - 1] : answer
    }
    args.preset ||= 'oss-project'
    if (!presets.includes(args.preset)) throw new Error(`Unknown preset "${args.preset}". Choose: ${presets.join(', ')}`)

    if (!args.guildId && rl) args.guildId = (await rl.question('Discord server ID: ')).trim()
    if (!/^\d{15,22}$/.test(args.guildId ?? '')) throw new Error('A valid Discord server ID is required')

    let local = args.local === true
    if (!args.yes && rl) {
      const answer = (await rl.question('Create a private local copy of the preset? [Y/n] ')).trim().toLowerCase()
      local = answer === '' || answer === 'y' || answer === 'yes'
    }
    if (local && !args.name && rl) args.name = (await rl.question('Project or community name: ')).trim()
    if (!args.sourceUrl && rl) args.sourceUrl = (await rl.question('Source URL for /about (optional): ')).trim()
    if (process.env.DISCORD_TOKEN) args.token = process.env.DISCORD_TOKEN

    const presetJson = local ? copyPresetToLocal(args.preset, args.name, args.force) : `presets/${args.preset}/preset.json`
    const presetPath = `../${presetJson}`
    const envPath = join(root, 'reference', '.env')
    if (existsSync(envPath) && !args.force) throw new Error('reference/.env already exists; use --force to replace it')
    const template = readFileSync(join(root, 'reference', '.env.example'), 'utf8')
    writeFileSync(envPath, buildEnv(template, { guildId: args.guildId, presetPath, sourceUrl: args.sourceUrl, token: args.token }))

    if (args.withSources) {
      const sourcesConfig = join(root, 'sources', 'sources.json')
      if (!existsSync(sourcesConfig) || args.force) {
        cpSync(join(root, 'sources', 'sources.example.json'), sourcesConfig)
      }
      const sourcesEnv = join(root, 'sources', '.env')
      if (!existsSync(sourcesEnv) || args.force) {
        let env = readFileSync(join(root, 'sources', '.env.example'), 'utf8')
        if (args.token) env = env.replace(/^ANNOUNCE_TOKEN=.*$/m, `ANNOUNCE_TOKEN=${args.token}`)
        writeFileSync(sourcesEnv, env)
      }
    }

    output.write('\nWrote reference/.env\n')
    output.write(`Preset: ${presetPath}\n`)
    output.write('\nValidate:\n')
    output.write('  node scripts/validate-presets.mjs\n')
    output.write('  node scripts/privacy-check.mjs\n')
    if (!args.token) output.write('Add DISCORD_TOKEN to reference/.env. The wizard never asks for it.\n')
    output.write('\nNext:\n')
    output.write('  cd reference\n')
    output.write('  bun install\n')
    output.write('  bun run doctor\n')
    output.write('  bun run setup\n')
    output.write('  bun run start\n')
    if (args.withSources) {
      output.write('\nEdit sources/sources.json and sources/.env, then:\n')
      output.write('  cd sources && bun install && bun run start\n')
    }
  } finally {
    rl?.close()
  }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
