#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { stdout as output } from 'node:process'
import { validatePreset } from './lib/validate.mjs'
import { addLanguages, LANGUAGE_CATALOG } from './lib/languages.mjs'

function usage() {
  output.write(`Guildwright languages

Adds language rooms to a preset without duplicating existing ones.

Usage:
  node scripts/add-languages.mjs <preset.json> --languages=de,en,fr --create-category
  node scripts/add-languages.mjs <preset.json> --all --create-category
  node scripts/add-languages.mjs <preset.json> --languages=de,en --reorder

Options:
  --languages=<list>  Comma-separated codes, keys, names, or labels
  --all               Add every language in the catalog
  --category=<key>    Language category key (default: languages)
  --create-category   Create the category if it does not exist
  --category-name=<n> Category name when creating (default: 🌍 Languages)
  --reorder           Put the selected languages in the requested order
  --update-topics     Replace topics on existing language channels
  --dry-run           Print the summary without writing
  --help, -h          Show this help

Catalog:
${LANGUAGE_CATALOG.map((entry) => `  ${entry.code.padEnd(6)} ${entry.key.padEnd(21)} ${entry.label}`).join('\n')}
`)
}

function parseArgs(argv) {
  const args = { category: 'languages', reorder: false, updateTopics: false, dryRun: false }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--all') args.all = true
    else if (value === '--reorder') args.reorder = true
    else if (value === '--create-category') args.createCategory = true
    else if (value === '--update-topics') args.updateTopics = true
    else if (value === '--dry-run') args.dryRun = true
    else if (value === '--help' || value === '-h') args.help = true
    else if (value.startsWith('--languages=')) args.languages = value.slice('--languages='.length)
    else if (value === '--languages') args.languages = argv[++index]
    else if (value.startsWith('--category=')) args.category = value.slice('--category='.length)
    else if (value === '--category') args.category = argv[++index]
    else if (value.startsWith('--category-name=')) args.categoryName = value.slice('--category-name='.length)
    else if (value === '--category-name') args.categoryName = argv[++index]
    else if (!value.startsWith('-') && !args.preset) args.preset = value
    else throw new Error(`Unknown argument "${value}"`)
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }
  if (!args.preset) throw new Error('Choose a preset path. See --help.')
  const presetPath = resolve(args.preset)
  if (!existsSync(presetPath)) throw new Error(`Preset not found: ${presetPath}`)

  const codes = args.all
    ? LANGUAGE_CATALOG.map((entry) => entry.code)
    : String(args.languages ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
  if (codes.length === 0) throw new Error('Pass --languages=<list> or --all. See --help.')

  const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
  const result = addLanguages(preset, codes, {
    category: args.category,
    categoryName: args.categoryName,
    createCategory: args.createCategory === true,
    reorder: args.reorder,
    updateTopics: args.updateTopics,
  })

  const check = validatePreset(preset)
  if (check.errors.length > 0) {
    output.write('Preset would be invalid; nothing written:\n')
    for (const error of check.errors) output.write(`  - ${error}\n`)
    process.exitCode = 1
    return
  }

  if (!args.dryRun) writeFileSync(presetPath, `${JSON.stringify(preset, null, 2)}\n`)

  output.write(`${args.dryRun ? 'Would update' : 'Updated'} ${presetPath}\n`)
  output.write(`  category: ${result.category}\n`)
  output.write(`  added:    ${result.added.join(', ') || 'none'}\n`)
  output.write(`  reused:   ${result.reused.join(', ') || 'none'}\n`)
  output.write(`  topics:   ${result.updated.join(', ') || 'none'}\n`)
  output.write(`  total:    ${result.total} language channel(s)\n`)
  for (const warning of check.warnings) output.write(`  warning: ${warning}\n`)
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
