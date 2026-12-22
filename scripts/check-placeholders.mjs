#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findPlaceholders, findPresetPlaceholders, placeholderDefinition } from './lib/placeholders.mjs'

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

function repoRoot(value) {
  return resolve(value ?? process.env.GUILDMOOT_ROOT ?? defaultRoot)
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Check a single preset directory (or preset.json file) for unresolved known
 * placeholders. Returns { preset, presetDir, unresolved }.
 */
export function checkPresetDirectory(target) {
  const resolved = resolve(target)
  const presetDir = isDirectory(resolved) ? resolved : resolve(resolved, '..')
  const presetPath = isFile(resolved) ? resolved : join(presetDir, 'preset.json')
  if (!existsSync(presetPath)) throw new Error(`preset.json not found: ${presetPath}`)
  const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
  const unresolved = findPresetPlaceholders(preset, (relativePath) => {
    const full = resolve(presetDir, relativePath)
    if (!full.startsWith(resolve(presetDir) + sep)) return null
    try {
      return isFile(full) ? readFileSync(full, 'utf8') : null
    } catch {
      return null
    }
  })

  // Also inspect copy files that exist but aren't referenced by preset.copy.
  const referenced = new Set(
    preset && typeof preset.copy === 'object' && !Array.isArray(preset.copy)
      ? Object.values(preset.copy).filter((value) => typeof value === 'string')
      : [],
  )
  const seen = new Set(unresolved.map((entry) => `${entry.path}:${entry.key}`))
  const walkCopy = (dir) => {
    if (!isDirectory(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walkCopy(full)
        continue
      }
      if (!entry.isFile()) continue
      const relativePath = relative(presetDir, full).split(sep).join('/')
      if (referenced.has(relativePath)) continue
      if (statSync(full).size > 2_000_000) continue
      const buffer = readFileSync(full)
      if (buffer.includes(0)) continue
      for (const key of findPlaceholders(buffer.toString('utf8'))) {
        const signature = `${relativePath}:${key}`
        if (seen.has(signature)) continue
        seen.add(signature)
        unresolved.push({ path: relativePath, key, placeholder: placeholderDefinition(key).placeholder })
      }
    }
  }
  walkCopy(join(presetDir, 'copy'))

  return {
    preset: preset && typeof preset.id === 'string' ? preset.id : relative(presetDir, join(presetDir, '..')),
    presetDir,
    unresolved,
  }
}

export function localPresetDirectories(root = repoRoot()) {
  const presetsDir = join(root, 'presets')
  if (!isDirectory(presetsDir)) return []
  return readdirSync(presetsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('local-'))
    .map((entry) => join(presetsDir, entry.name))
    .filter((dir) => existsSync(join(dir, 'preset.json')))
    .sort()
}

export function checkLocalPresets(targets, { root = repoRoot() } = {}) {
  const dirs = targets && targets.length > 0 ? targets.map((target) => resolve(target)) : localPresetDirectories(root)
  const results = dirs.map((dir) => checkPresetDirectory(dir))
  const failed = results.filter((result) => result.unresolved.length > 0)
  return { results, failed }
}

function usage() {
  console.log(`Guildmoot placeholder check

Verifies that private local presets (presets/local-*) have no unresolved known
[PLACEHOLDER] tokens left. Shipped presets intentionally contain placeholders
and are exempt.

Usage:
  node scripts/check-placeholders.mjs
  node scripts/check-placeholders.mjs presets/local-my-project
  node scripts/check-placeholders.mjs presets/local-my-project/preset.json
  node scripts/check-placeholders.mjs --root <dir>
`)
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) {
    usage()
    return 0
  }
  let root = repoRoot()
  const rawTargets = []
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value.startsWith('--root=')) root = repoRoot(value.slice('--root='.length))
    else if (value === '--root') {
      root = repoRoot(argv[++index])
    } else if (!value.startsWith('-')) {
      rawTargets.push(value)
    }
  }
  const targets = rawTargets.map((value) => resolve(root, value))
  const { results, failed } = checkLocalPresets(targets, { root })
  if (results.length === 0) {
    console.log('PASS  no local presets found; nothing to check')
    return 0
  }
  for (const result of results) {
    const label = result.presetDir.split(sep).pop()
    if (result.unresolved.length === 0) {
      console.log(`PASS  ${label}`)
      continue
    }
    console.log(`FAIL  ${label}`)
    for (const entry of result.unresolved) {
      console.log(`      ${entry.path}: unresolved placeholder ${entry.placeholder}`)
    }
  }
  console.log('')
  console.log(`${results.length} local preset(s), ${failed.length} with unresolved placeholders`)
  return failed.length > 0 ? 1 : 0
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
