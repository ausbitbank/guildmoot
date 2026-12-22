#!/usr/bin/env node
// Three-way upgrade for local preset copies created by `npm run init -- --local`.
// Usage: node scripts/upgrade-preset.mjs [local-preset] [--check] [--apply]
//          [--source <preset>] [--json]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SIDECAR_NAME,
  applyUpgrade,
  formatDiff,
  formatUpgradeReport,
  planUpgrade,
  readPresetFiles,
  readSourceSidecar,
} from './lib/upgrade.mjs'

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

const USAGE = `Usage: node scripts/upgrade-preset.mjs [local-preset] [options]

Upgrade a private presets/local-* copy against its upstream preset using a
three-way merge: your local edits are preserved, upstream changes are merged,
and conflicts are reported without writing anything.

Options:
  --check, --dry-run   Show changes and conflicts without writing (default)
  --apply              Validate, write the merge, and refresh the sidecar
  --source <preset>    Upstream preset id (default: sidecar source)
  --json               Print a machine-readable summary
  --root <dir>         Repository root (default: repository containing script)
  --source-dir <dir>   Explicit upstream preset folder (advanced/testing)
  --help, -h           Show this help

The upgrade only writes inside the selected local preset folder. It never
modifies reference/.env, sources, or the upstream preset.
`

export function parseArgs(argv) {
  const options = {
    target: undefined,
    action: undefined,
    source: undefined,
    sourceDir: undefined,
    root: undefined,
    json: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--help' || argument === '-h') options.help = true
    else if (argument === '--check' || argument === '--dry-run') options.action = 'check'
    else if (argument === '--apply') options.action = 'apply'
    else if (argument === '--json') options.json = true
    else if (argument === '--source') options.source = argv[++index]
    else if (argument.startsWith('--source=')) options.source = argument.slice('--source='.length)
    else if (argument === '--source-dir') options.sourceDir = argv[++index]
    else if (argument.startsWith('--source-dir=')) options.sourceDir = argument.slice('--source-dir='.length)
    else if (argument === '--root') options.root = argv[++index]
    else if (argument.startsWith('--root=')) options.root = argument.slice('--root='.length)
    else if (argument.startsWith('-')) throw new Error(`Unknown option: ${argument}`)
    else if (!options.target) options.target = argument
    else throw new Error(`Unexpected argument: ${argument}`)
  }
  if (options.action === undefined) options.action = 'check'
  return options
}

function listManagedPresets(presetsDir) {
  if (!existsSync(presetsDir)) return []
  return readdirSync(presetsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(presetsDir, entry.name, SIDECAR_NAME)))
    .map((entry) => entry.name)
    .sort()
}

function resolveLocalDir(target, root, presetsDir) {
  if (target) {
    const candidates = [
      resolve(target),
      resolve(root, target),
      join(presetsDir, target),
      join(presetsDir, `local-${target}`),
    ]
    for (const candidate of candidates) {
      if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate
    }
    throw new Error(`Local preset not found: ${target}`)
  }
  const managed = listManagedPresets(presetsDir)
  if (managed.length === 0) {
    throw new Error('No local preset copies with a .guildmoot-source.json sidecar were found under presets/')
  }
  if (managed.length > 1) {
    throw new Error(`Multiple local presets found; choose one of: ${managed.join(', ')}`)
  }
  return join(presetsDir, managed[0])
}

function readRootVersion(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? ''
  } catch {
    return ''
  }
}

export function run(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  const options = parseArgs(argv)
  if (options.help) {
    io.stdout.write(USAGE)
    return 0
  }
  const root = resolve(options.root ?? defaultRoot)
  const presetsDir = join(root, 'presets')
  const localDir = resolveLocalDir(options.target, root, presetsDir)
  const sidecar = readSourceSidecar(localDir)
  if (!sidecar) {
    throw new Error(`Not a managed local preset (missing ${SIDECAR_NAME}): ${relative(root, localDir)}`)
  }
  const sourceId = options.source ?? sidecar.source ?? sidecar.sourcePreset
  if (!sourceId) throw new Error(`No source preset recorded in ${relLabel(root, localDir)}`)
  const sourceDir = resolve(options.sourceDir ?? join(presetsDir, sourceId))
  if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
    throw new Error(`Source preset "${sourceId}" not found at ${relLabel(root, sourceDir)}`)
  }
  if (resolve(localDir) === resolve(sourceDir)) {
    throw new Error('Local preset and source preset are the same folder')
  }

  const sourceVersion = readRootVersion(root)
  const sourcePath = relative(root, sourceDir).split('\\').join('/')
  const plan = planUpgrade({
    localDir,
    sourceDir,
    sidecar,
    sourceId,
    sourceVersion,
  })
  plan.sourcePath = sourcePath

  const localLabel = relLabel(root, localDir)
  if (options.action === 'check') {
    const blocked = plan.conflicts.length > 0 || plan.validationErrors.length > 0
    const localFiles = readPresetFiles(localDir)
    const diffs = plan.changes.map((change) => ({
      path: change.path,
      action: change.action,
      diff: formatDiff(
        change.path,
        change.action === 'add' ? '' : (localFiles[change.path] ?? ''),
        change.action === 'delete' ? '' : (plan.mergedFiles[change.path] ?? ''),
      ),
    }))
    if (options.json) {
      io.stdout.write(
        `${JSON.stringify(
          {
            ok: !blocked,
            action: 'check',
            local: localLabel,
            source: sourceId,
            conflicts: plan.conflicts,
            validationErrors: plan.validationErrors,
            changes: plan.changes,
            diff: diffs,
          },
          null,
          2,
        )}\n`,
      )
    } else {
      io.stdout.write(`${formatUpgradeReport(plan, localLabel)}\n`)
      for (const entry of diffs) {
        io.stdout.write(`\n${entry.diff}\n`)
      }
      if (plan.changes.length > 0) {
        io.stdout.write('\nRun again with --apply to write these changes.\n')
      }
    }
    return blocked || plan.changes.length > 0 ? 1 : 0
  }

  // Apply only when there are no unresolved conflicts and the merged preset validates.
  if (plan.conflicts.length > 0 || plan.validationErrors.length > 0) {
    if (options.json) {
      io.stdout.write(
        `${JSON.stringify(
          {
            ok: false,
            action: 'apply',
            local: localLabel,
            source: sourceId,
            conflicts: plan.conflicts,
            validationErrors: plan.validationErrors,
            changes: plan.changes,
            applied: 0,
          },
          null,
          2,
        )}\n`,
      )
    } else {
      io.stdout.write(`${formatUpgradeReport(plan, localLabel)}\n`)
      if (plan.conflicts.length > 0) {
        io.stderr.write('upgrade-preset: unresolved conflicts; nothing was written\n')
      } else {
        io.stderr.write('upgrade-preset: validation failed; nothing was written\n')
      }
    }
    return 1
  }

  applyUpgrade(plan, {
    sourcePath,
    sourceVersion,
    localId: sidecar.localId ?? basename(localDir),
  })
  if (options.json) {
    io.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          action: 'apply',
          local: localLabel,
          source: sourceId,
          conflicts: [],
          validationErrors: [],
          changes: plan.changes,
          applied: plan.changes.length,
        },
        null,
        2,
      )}\n`,
    )
  } else {
    io.stdout.write(`${formatUpgradeReport(plan, localLabel)}\n`)
  }
  return 0
}

function relLabel(root, path) {
  const value = relative(root, path)
  return value || '.'
}

function isMain() {
  return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
}

if (isMain()) {
  try {
    process.exitCode = run(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`upgrade-preset: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
