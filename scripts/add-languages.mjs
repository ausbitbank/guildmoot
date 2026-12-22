#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { stdout as output } from 'node:process'
import { validatePreset } from './lib/validate.mjs'
import {
  addLanguages,
  LANGUAGE_CATALOG,
  listConfiguredLanguages,
  mergeLanguageCatalog,
  normalizeLanguageEntry,
  removeLanguages,
  resolveLanguages,
} from './lib/languages.mjs'

function usage() {
  output.write(`Guildmoot languages v2

Add, list, or remove language rooms in a preset without duplicating existing
ones. Topics may include [PROJECT]; it is replaced with preset.name.

Usage:
  node scripts/add-languages.mjs <preset.json> --list
  node scripts/add-languages.mjs <preset.json> --languages=de,en,fr --create-category
  node scripts/add-languages.mjs <preset.json> --all --create-category
  node scripts/add-languages.mjs <preset.json> --languages=de,en --reorder
  node scripts/add-languages.mjs <preset.json> --add=sv --languages=de
  node scripts/add-languages.mjs <preset.json> --add "sv=Svenska|Chat about [PROJECT] på svenska."
  node scripts/add-languages.mjs <preset.json> --catalog custom-languages.json --languages=xx
  node scripts/add-languages.mjs <preset.json> --remove=de --confirm

Options:
  --languages=<list>  Comma-separated codes, keys, names, or labels
  --all               Add every language in the catalog
  --add <spec>        Add a catalog language or custom definition
                      ("code", "code=Label", or "code=Label|Topic=..."),
                      repeatable
  --catalog <file>    JSON file with custom catalog entries ({code,key,name,
                      label,topic,aliases}) or an array of entries
  --list              List the languages configured in the preset
  --list-catalog      List the active language catalog
  --remove=<list>     Remove languages from the preset; requires --confirm
  --confirm           Confirm a destructive --remove (secret-free edit only)
  --category=<key>    Language category key (default: languages)
  --create-category   Create the category if it does not exist
  --category-name=<n> Category name when creating (default: 🌍 Languages)
  --reorder           Put the selected languages in the requested order
  --update-topics     Replace topics on existing language channels
  --dry-run           Print the summary without writing
  --help, -h          Show this help

Removing a language edits preset.json only. Discord channels are never deleted
by the kit, so a live reconcile is required afterward to remove them manually.

Catalog:
${LANGUAGE_CATALOG.map((entry) => `  ${entry.code.padEnd(6)} ${entry.key.padEnd(21)} ${entry.label}`).join('\n')}
`)
}

function parseArgs(argv) {
  const args = {
    category: 'languages',
    reorder: false,
    updateTopics: false,
    dryRun: false,
    add: [],
    remove: false,
    confirm: false,
    list: false,
    listCatalog: false,
    addBare: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--all') args.all = true
    else if (value === '--reorder') args.reorder = true
    else if (value === '--create-category') args.createCategory = true
    else if (value === '--update-topics') args.updateTopics = true
    else if (value === '--dry-run') args.dryRun = true
    else if (value === '--list' || value === '--list-configured') args.list = true
    else if (value === '--list-catalog') args.listCatalog = true
    else if (value === '--confirm' || value === '--yes' || value === '-y') args.confirm = true
    else if (value === '--help' || value === '-h') args.help = true
    else if (value === '--remove') {
      args.remove = true
      const next = argv[index + 1]
      if (next && !next.startsWith('-') && !/\.json$/i.test(next)) {
        args.removeCodes = next
        index += 1
      }
    } else if (value.startsWith('--remove=')) {
      args.remove = true
      args.removeCodes = value.slice('--remove='.length)
    } else if (value.startsWith('--languages=')) args.languages = value.slice('--languages='.length)
    else if (value === '--languages') args.languages = argv[++index]
    else if (value.startsWith('--catalog=')) args.catalog = value.slice('--catalog='.length)
    else if (value === '--catalog') args.catalog = argv[++index]
    else if (value.startsWith('--add=')) args.add.push(value.slice('--add='.length))
    else if (value === '--add') {
      const next = argv[index + 1]
      if (next && !next.startsWith('-') && !/\.json$/i.test(next)) {
        args.add.push(next)
        index += 1
      } else {
        args.addBare = true
      }
    } else if (value.startsWith('--category=')) args.category = value.slice('--category='.length)
    else if (value === '--category') args.category = argv[++index]
    else if (value.startsWith('--category-name=')) args.categoryName = value.slice('--category-name='.length)
    else if (value === '--category-name') args.categoryName = argv[++index]
    else if (value.startsWith('--code=')) args.code = value.slice('--code='.length)
    else if (value === '--code') args.code = argv[++index]
    else if (value.startsWith('--label=')) args.label = value.slice('--label='.length)
    else if (value === '--label') args.label = argv[++index]
    else if (value.startsWith('--topic=')) args.topic = value.slice('--topic='.length)
    else if (value === '--topic') args.topic = argv[++index]
    else if (value.startsWith('--key=')) args.key = value.slice('--key='.length)
    else if (value === '--key') args.key = argv[++index]
    else if (value.startsWith('--name=')) args.name = value.slice('--name='.length)
    else if (value === '--name') args.name = argv[++index]
    else if (!value.startsWith('-') && !args.preset) args.preset = value
    else throw new Error(`Unknown argument "${value}"`)
  }
  return args
}

function loadCatalogFile(path) {
  const full = resolve(path)
  if (!existsSync(full)) throw new Error(`Catalog file not found: ${full}`)
  let data
  try {
    data = JSON.parse(readFileSync(full, 'utf8'))
  } catch (error) {
    throw new Error(`Invalid catalog JSON in ${full}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const entries = Array.isArray(data) ? data : Array.isArray(data?.languages) ? data.languages : [data]
  // Validate eagerly so bad files fail before any preset is touched.
  mergeLanguageCatalog(entries)
  return entries
}

function parseAddSpec(raw) {
  const text = String(raw ?? '').trim()
  if (!text) throw new Error('Empty --add value')
  if (text.startsWith('{')) {
    try {
      return normalizeLanguageEntry(JSON.parse(text))
    } catch (error) {
      throw new Error(
        `Invalid custom language definition "${text}": ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  let head = text
  let label
  let topic
  if (text.includes('|')) {
    const parts = text.split('|')
    head = parts[0]
    if (head.includes('=')) {
      const index = head.indexOf('=')
      label = head.slice(index + 1).trim()
      head = head.slice(0, index).trim()
      topic = parts.slice(1).join('|').trim()
    } else if (parts.length >= 3) {
      label = parts[1].trim()
      topic = parts.slice(2).join('|').trim()
    } else {
      label = parts[1].trim()
    }
  }
  if (head.includes('=')) {
    const index = head.indexOf('=')
    if (!label) label = head.slice(index + 1).trim()
    head = head.slice(0, index).trim()
  }
  const code = head
  if (!code) throw new Error(`Invalid --add definition "${raw}"`)
  return normalizeLanguageEntry({
    code,
    label: label || code,
    topic: topic || undefined,
  })
}

function printCatalog(catalog) {
  output.write(`Language catalog (${catalog.length} entries):\n`)
  for (const entry of catalog) {
    output.write(`  ${entry.code.padEnd(6)} ${entry.key.padEnd(21)} ${entry.label}\n`)
  }
}

function printValidationErrors(errors) {
  output.write('Preset would be invalid; nothing written:\n')
  for (const error of errors) output.write(`  - ${error}\n`)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }
  const customEntries = args.catalog ? loadCatalogFile(args.catalog) : []
  const activeCatalog = mergeLanguageCatalog(customEntries)

  if (!args.preset) throw new Error('Choose a preset path. See --help.')
  const presetPath = resolve(args.preset)
  if (!existsSync(presetPath)) throw new Error(`Preset not found: ${presetPath}`)

  if (args.listCatalog) {
    printCatalog(activeCatalog)
    return
  }

  const preset = JSON.parse(readFileSync(presetPath, 'utf8'))

  if (args.list) {
    const configured = listConfiguredLanguages(preset, {
      category: args.category,
      catalog: customEntries,
    })
    output.write(`Configured languages in ${presetPath} (category: ${args.category}): ${configured.length}\n`)
    for (const entry of configured) {
      const code = entry.code ?? '-'
      output.write(`  ${code.padEnd(6)} ${entry.key.padEnd(21)} ${entry.name}\n`)
      if (entry.topic) output.write(`         ${entry.topic}\n`)
    }
    if (configured.length === 0) output.write('  none\n')
    return
  }

  if (args.remove) {
    if (args.add.length > 0 || args.addBare || args.all || (args.removeCodes && args.languages)) {
      throw new Error('Use --remove by itself (with --languages=<list> or --remove=<list>).')
    }
    const removeCodes = args.removeCodes ?? args.languages ?? ''
    if (!args.confirm) {
      throw new Error(
        'Refusing to remove languages without explicit confirmation. Pass --confirm. ' +
          'Note that removal edits preset.json only; a live reconcile is required afterward.',
      )
    }
    const result = removeLanguages(preset, removeCodes, {
      category: args.category,
      catalog: customEntries,
      confirm: true,
    })
    const check = validatePreset(preset, { strict: false })
    if (check.errors.length > 0) {
      printValidationErrors(check.errors)
      process.exitCode = 1
      return
    }
    if (!args.dryRun) writeFileSync(presetPath, `${JSON.stringify(preset, null, 2)}\n`)
    output.write(`${args.dryRun ? 'Would update' : 'Updated'} ${presetPath}\n`)
    output.write(`  category: ${result.category}\n`)
    output.write(`  removed:  ${result.removed.join(', ') || 'none'}\n`)
    output.write(`  total:    ${result.total} language channel(s)\n`)
    output.write(
      '  warning:  live reconcile required: removed channels remain in Discord; reconcile live and remove them manually if desired.\n',
    )
    for (const warning of check.warnings) output.write(`  warning: ${warning}\n`)
    return
  }

  const codes = []
  if (args.languages) {
    codes.push(
      ...String(args.languages)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    )
  }
  if (args.all) codes.push(...activeCatalog.map((entry) => entry.code))

  const extraEntries = [...customEntries]
  for (const spec of args.add) {
    let resolved = null
    try {
      resolved = resolveLanguages([spec], activeCatalog)
    } catch {
      resolved = null
    }
    if (resolved && resolved.length > 0) {
      codes.push(resolved[0].code)
      continue
    }
    const entry = parseAddSpec(spec)
    extraEntries.push(entry)
    codes.push(entry.code)
  }
  if (args.addBare || args.code) {
    if (!args.code) throw new Error('Pass --add <code> or provide --code with optional --label/--topic.')
    const entry = normalizeLanguageEntry({
      code: args.code,
      key: args.key,
      name: args.name,
      label: args.label,
      topic: args.topic,
    })
    extraEntries.push(entry)
    codes.push(entry.code)
  }
  if (codes.length === 0) throw new Error('Pass --languages=<list>, --add, or --all. See --help.')

  const result = addLanguages(preset, codes, {
    category: args.category,
    categoryName: args.categoryName,
    createCategory: args.createCategory === true,
    reorder: args.reorder,
    updateTopics: args.updateTopics,
    catalog: extraEntries,
  })

  const check = validatePreset(preset)
  if (check.errors.length > 0) {
    printValidationErrors(check.errors)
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
