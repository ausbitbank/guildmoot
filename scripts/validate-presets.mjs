#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validatePreset } from './lib/validate.mjs'
import { loadReferenceDataset } from './lib/reference.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const presetsDir = join(root, 'presets')
const json = process.argv.includes('--json')
const strict = process.argv.includes('--strict')

let failed = 0
let totalWarnings = 0
const results = []

for (const entry of readdirSync(presetsDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const dir = join(presetsDir, entry.name)
  const presetPath = join(dir, 'preset.json')
  let raw
  try {
    raw = readFileSync(presetPath, 'utf8')
  } catch {
    results.push({ preset: entry.name, errors: ['missing preset.json'], warnings: [] })
    failed += 1
    continue
  }

  let preset
  try {
    preset = JSON.parse(raw)
  } catch (error) {
    results.push({
      preset: entry.name,
      errors: [`invalid JSON: ${error instanceof Error ? error.message : String(error)}`],
      warnings: [],
    })
    failed += 1
    continue
  }

  const copyFiles = new Set()
  const readCopy = (relativePath) => {
    const target = resolve(dir, relativePath)
    if (!target.startsWith(resolve(dir) + '/')) return null
    try {
      if (!statSync(target).isFile()) return null
      copyFiles.add(relativePath)
      return readFileSync(target, 'utf8')
    } catch {
      return null
    }
  }

  const validation = validatePreset(preset, { readCopy, strict })
  const errors = [...validation.errors]
  let warnings = [...validation.warnings]

  if (typeof preset.reference === 'string') {
    const loaded = loadReferenceDataset(dir, preset.reference)
    for (const problem of loaded.problems) errors.push(problem)
  }

  // Flag copy files that exist but are not referenced by the preset.
  const copyDir = join(dir, 'copy')
  try {
    for (const file of readdirSync(copyDir)) {
      const relativePath = `copy/${file}`
      if (file.endsWith('.md') && !copyFiles.has(relativePath)) {
        warnings.push(`${relativePath}: not referenced by preset.copy or channel starters`)
      }
    }
  } catch {
    // No copy directory; the preset may intentionally inline everything.
  }

  if (preset.id && preset.id !== entry.name) {
    warnings.push(`id: "${preset.id}" does not match folder name "${entry.name}"`)
  }

  if (strict && warnings.length > 0) {
    errors.push(...warnings)
    warnings = []
  }
  totalWarnings += warnings.length

  if (errors.length > 0) failed += 1
  results.push({ preset: entry.name, errors, warnings })
}

if (json) {
  console.log(JSON.stringify({ failed, totalWarnings, results }, null, 2))
} else {
  for (const result of results) {
    const status = result.errors.length === 0 ? 'PASS' : 'FAIL'
    console.log(`${status}  ${result.preset}`)
    for (const warning of result.warnings) console.log(`      warn  ${warning}`)
    for (const error of result.errors) console.log(`      error ${error}`)
  }
  console.log('')
  console.log(`${results.length} preset(s), ${failed} failed, ${totalWarnings} warning(s)`)
}

if (failed > 0) process.exit(1)
