#!/usr/bin/env node
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import { fileURLToPath } from 'node:url'
import { scanDirectory } from './lib/privacy.mjs'
import {
  findPresetPlaceholders,
  normalizePlaceholderValues,
  parseBriefPlaceholders,
  parsePlaceholderAssignment,
  substitutePlaceholders,
  substitutePlaceholdersDeep,
} from './lib/placeholders.mjs'
import { SIDECAR_NAME, buildSourceSidecar, readPresetFiles, writeSourceSidecar } from './lib/upgrade.mjs'

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

function repoRoot(value) {
  return resolve(value ?? process.env.GUILDMOOT_ROOT ?? defaultRoot)
}

export function slugify(value) {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'project'
  )
}

export function buildEnv(template, options) {
  let env = template
    .replace(/^DISCORD_GUILD_ID=.*$/m, `DISCORD_GUILD_ID=${options.guildId}`)
    .replace(/^PRESET_PATH=.*$/m, `PRESET_PATH=${options.presetPath}`)
    .replace(/^SOURCE_URL=.*$/m, `SOURCE_URL=${options.sourceUrl ?? ''}`)
  if (options.token) env = env.replace(/^DISCORD_TOKEN=.*$/m, `DISCORD_TOKEN=${options.token}`)
  return env
}

function readPackageVersion(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? ''
  } catch {
    return ''
  }
}

function resolveBriefValues(root, inputs) {
  const values = {}
  for (const raw of inputs) {
    if (raw === undefined || raw === null) continue
    const text = String(raw)
    const candidates = [resolve(text), resolve(root, text)]
    const file = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
    const content = file ? readFileSync(file, 'utf8') : text
    Object.assign(values, parseBriefPlaceholders(content))
  }
  return values
}

export function resolveInitPlaceholders({ name, json, preset, root, brief = [], set = [] }) {
  const defaults = {}
  const projectName = name || json?.name || preset
  if (projectName) defaults.PROJECT = projectName
  const briefValues = resolveBriefValues(root, Array.isArray(brief) ? brief : [brief])
  const values = {
    ...defaults,
    ...normalizePlaceholderValues(briefValues),
  }
  const assignments = Array.isArray(set) ? set : []
  if (Array.isArray(assignments)) {
    for (const assignment of assignments) {
      const { key, value } = parsePlaceholderAssignment(assignment)
      values[key] = value
    }
  } else if (assignments && typeof assignments === 'object') {
    Object.assign(values, normalizePlaceholderValues(assignments))
  }
  return values
}

function substituteLocalFiles(targetDir, values) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      const rel = relative(targetDir, full).split(sep).join('/')
      if (rel === 'preset.json' || rel === SIDECAR_NAME) continue
      if (entry.name === '.env' || entry.name.startsWith('.env.')) continue
      if (statSync(full).size > 2_000_000) continue
      const buffer = readFileSync(full)
      if (buffer.includes(0)) continue
      const text = buffer.toString('utf8')
      const replaced = substitutePlaceholders(text, values)
      if (replaced !== text) writeFileSync(full, replaced)
    }
  }
  walk(targetDir)
}

export function copyPresetToLocal(preset, name, force = false, options = {}) {
  const root = repoRoot(options.root)
  const sourceDir = join(root, 'presets', preset)
  if (!existsSync(sourceDir)) throw new Error(`Unknown preset "${preset}"`)
  const slug = slugify(name || preset)
  const id = `local-${slug}`
  const targetDir = join(root, 'presets', id)
  if (existsSync(targetDir) && !force) throw new Error(`Preset folder already exists: presets/${id}`)

  // Resolve user-supplied placeholder values before touching the filesystem so
  // invalid assignments or missing briefs never leave a half-written copy.
  const existing = existsSync(targetDir)
  const sourceJson = JSON.parse(readFileSync(join(sourceDir, 'preset.json'), 'utf8'))
  const values = resolveInitPlaceholders({
    name,
    json: { ...sourceJson, id, ...(name ? { name } : {}) },
    preset,
    root,
    brief: options.brief ?? options.briefs ?? [],
    set: options.set ?? options.sets ?? options.placeholderValues ?? options.values ?? [],
  })

  // Capture the pristine source before copying so the upgrade sidecar can
  // perform a real three-way merge against the original upstream snapshot.
  const baseFiles = readPresetFiles(sourceDir)
  cpSync(sourceDir, targetDir, { recursive: true, force })
  const presetPath = join(targetDir, 'preset.json')
  let json = { ...sourceJson, id }
  if (name) json.name = name
  json = substitutePlaceholdersDeep(json, values)
  json.id = id
  writeFileSync(presetPath, `${JSON.stringify(json, null, 2)}\n`)
  substituteLocalFiles(targetDir, values)

  const sidecar = buildSourceSidecar({
    sourcePreset: preset,
    sourcePath: `presets/${preset}`,
    sourceVersion: options.sourceVersion ?? readPackageVersion(root),
    localId: id,
    baseFiles,
  })
  writeSourceSidecar(targetDir, sidecar)

  if (options.scanPrivacy !== false) {
    const findings = scanDirectory(targetDir, {
      root,
      allowInvites: options.allowInvites ?? [],
      // Local presets live under gitignored presets/local-* paths, but they
      // still must not contain private material before they are used.
      isIgnored: () => false,
    })
    if (findings.length > 0) {
      if (!existing) rmSync(targetDir, { recursive: true, force: true })
      const detail = findings
        .map((finding) => `${finding.file}:${finding.line}:${finding.column} ${finding.kind} ${finding.preview}`)
        .join('; ')
      throw new Error(`Privacy scan failed for presets/${id}: ${detail}`)
    }
  }
  return `presets/${id}/preset.json`
}

function listPresets(root) {
  return readdirSync(join(root, 'presets'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('local-'))
    .map((entry) => entry.name)
    .sort()
}

function parseArgs(argv) {
  const args = {
    force: false,
    withSources: false,
    yes: false,
    sets: [],
    briefs: [],
  }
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
    else if (value.startsWith('--set=')) args.sets.push(value.slice('--set='.length))
    else if (value === '--set') {
      const next = argv[++i]
      if (next === undefined) throw new Error('--set requires KEY=value')
      args.sets.push(next)
    } else if (value.startsWith('--brief=')) args.briefs.push(value.slice('--brief='.length))
    else if (value === '--brief') {
      const next = argv[++i]
      if (next === undefined) throw new Error('--brief requires a file path')
      args.briefs.push(next)
    } else if (value.startsWith('--root=')) args.root = value.slice('--root='.length)
    else if (value === '--root') args.root = argv[++i]
    else if (value === '--help' || value === '-h') args.help = true
  }
  return args
}

function usage() {
  output.write(`Guildmoot init

Writes reference/.env and optionally creates a private preset copy.

Usage:
  npm run init
  npm run init -- --preset oss-project --guild-id <server-id> --local --name "My Project"
  npm run init -- --preset oss-project --guild-id <server-id> --local --name "My Project" \\
    --brief project-brief.md --set "TIMEZONE=UTC" --set "DOCS LINK=https://docs.example.test"
  npm run init -- --preset creator-community --guild-id <server-id> --with-sources --yes

Options:
  --preset <id>       Preset folder name (default: ask or oss-project)
  --guild-id <id>     Discord server ID
  --name <name>       Project name for a private local preset
  --source-url <url>  Optional /about link
  --local             Copy the preset to presets/local-<slug>/
  --set KEY=value     Fill a canonical [PLACEHOLDER] in the local preset (repeatable)
  --brief <file>      Read KEY: value placeholder assignments from a brief (repeatable)
  --with-sources      Create sources/sources.json and sources/.env if missing
  --force             Replace existing env/config files
  --yes, -y           Do not prompt
  --root <dir>        Repository root (default: repository containing script)

Known placeholders: PROJECT, SERVER, CREATOR, GAME / GROUP, DOCS LINK,
SITE LINK, STATUS LINK, CODE LINK, SUPPORT LINK, RESPONSE TARGET, TIMEZONE,
PLACEHOLDER. --set and --brief require --local. Unresolved placeholders stay
in the local draft and are reported by validate-presets --strict.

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
  const root = repoRoot(args.root)
  const presets = listPresets(root)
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
    if (!presets.includes(args.preset))
      throw new Error(`Unknown preset "${args.preset}". Choose: ${presets.join(', ')}`)

    if (args.sets.length > 0 || args.briefs.length > 0) {
      if (!args.local) throw new Error('--set and --brief require --local (they only modify private local copies)')
      for (const briefPath of args.briefs) {
        const candidates = [resolve(briefPath), resolve(root, briefPath)]
        if (!candidates.some((candidate) => existsSync(candidate))) {
          throw new Error(`Brief file not found: ${briefPath}`)
        }
      }
    }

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

    const presetJson = local
      ? copyPresetToLocal(args.preset, args.name, args.force, {
          root,
          set: args.sets,
          brief: args.briefs.map((briefPath) => {
            const candidates = [resolve(briefPath), resolve(root, briefPath)]
            return candidates.find((candidate) => existsSync(candidate))
          }),
          sourceVersion: readPackageVersion(root),
        })
      : `presets/${args.preset}/preset.json`
    const presetPath = `../${presetJson}`
    const envPath = join(root, 'reference', '.env')
    if (existsSync(envPath) && !args.force) throw new Error('reference/.env already exists; use --force to replace it')
    const template = readFileSync(join(root, 'reference', '.env.example'), 'utf8')
    writeFileSync(
      envPath,
      buildEnv(template, { guildId: args.guildId, presetPath, sourceUrl: args.sourceUrl, token: args.token }),
    )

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
    if (local) {
      const localDir = join(root, 'presets', presetJson.split('/')[1])
      const preset = JSON.parse(readFileSync(join(localDir, 'preset.json'), 'utf8'))
      const unresolved = findPresetPlaceholders(preset, (relativePath) => {
        const full = join(localDir, relativePath)
        return existsSync(full) ? readFileSync(full, 'utf8') : null
      })
      if (unresolved.length > 0) {
        output.write(`\nUnresolved placeholders (${unresolved.length}) in ${presetJson}:\n`)
        for (const item of unresolved) {
          output.write(`  ${item.path}: ${item.placeholder}\n`)
        }
        output.write('Fill them with --set KEY=value or edit the copy before publishing.\n')
      } else {
        output.write('All known placeholders in the local preset are filled.\n')
      }
    }
    output.write('\nValidate:\n')
    output.write('  node scripts/validate-presets.mjs\n')
    output.write('  node scripts/check-placeholders.mjs\n')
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
