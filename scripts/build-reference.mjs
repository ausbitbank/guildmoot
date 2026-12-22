#!/usr/bin/env node
// Builds a deterministic reference dataset from JSON, JSONL, or CSV inputs.
// Usage: node scripts/build-reference.mjs <input...> --out reference.json
//          [--name <name>] [--home-url <url>] [--check] [--urls[=<path>]]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildReferenceDataset,
  collectReferenceUrls,
  readReferenceInput,
  serializeReferenceDataset,
  validateReferenceDataset,
} from './lib/reference.mjs'

const USAGE = `Usage: node scripts/build-reference.mjs <input...> [options]

Build a stable-id reference dataset for /lookup from JSON, JSONL, or CSV.

Inputs: .json (dataset, array, or entry), .jsonl/.ndjson, .csv, .txt ("Title | url")

Options:
  --out, -o <path>       Write the dataset to <path> (default: stdout)
  --name <name>          Dataset name (default: input metadata or "Reference")
  --home-url <url>       Optional absolute http(s) home URL
  --category <name>      Default category for entries without one (default: General)
  --check                Exit non-zero if the output would change
  --urls[=<path>]        Print unique URLs, or write them as JSON to <path>
  --help, -h             Show this help
`

export function parseArgs(argv) {
  const options = {
    inputs: [],
    out: undefined,
    name: undefined,
    homeUrl: undefined,
    category: undefined,
    check: false,
    urls: false,
    urlsPath: undefined,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--help' || argument === '-h') {
      options.help = true
    } else if (argument === '--out' || argument === '-o') {
      options.out = argv[++index]
    } else if (argument.startsWith('--out=')) {
      options.out = argument.slice('--out='.length)
    } else if (argument === '--name') {
      options.name = argv[++index]
    } else if (argument.startsWith('--name=')) {
      options.name = argument.slice('--name='.length)
    } else if (argument === '--home-url') {
      options.homeUrl = argv[++index]
    } else if (argument.startsWith('--home-url=')) {
      options.homeUrl = argument.slice('--home-url='.length)
    } else if (argument === '--category') {
      options.category = argv[++index]
    } else if (argument.startsWith('--category=')) {
      options.category = argument.slice('--category='.length)
    } else if (argument === '--check') {
      options.check = true
    } else if (argument === '--urls') {
      options.urls = true
    } else if (argument.startsWith('--urls=')) {
      options.urls = true
      options.urlsPath = argument.slice('--urls='.length)
    } else if (argument === '--') {
      options.inputs.push(...argv.slice(index + 1))
      break
    } else if (argument.startsWith('-') && argument !== '-') {
      throw new Error(`Unknown option: ${argument}`)
    } else {
      options.inputs.push(argument)
    }
  }
  if (options.out === undefined && argv.some((arg) => arg === '--out' || arg === '-o')) {
    throw new Error('--out requires a path')
  }
  return options
}

export function run(argv, io = { stdout: process.stdout, stderr: process.stderr, stdin: process.stdin }) {
  const options = parseArgs(argv)
  if (options.help) {
    io.stdout.write(USAGE)
    return 0
  }
  if (options.inputs.length === 0) {
    io.stderr.write('build-reference: at least one input file is required\n\n')
    io.stderr.write(USAGE)
    return 2
  }

  const entries = []
  const meta = {}
  let stdinText
  for (const input of options.inputs) {
    let parsed
    if (input === '-') {
      if (stdinText === undefined) stdinText = readFileSync(0, 'utf8')
      parsed = readReferenceInput('stdin.jsonl', stdinText)
    } else {
      const absolute = resolve(input)
      if (!existsSync(absolute)) throw new Error(`Input file not found: ${input}`)
      parsed = readReferenceInput(absolute, readFileSync(absolute, 'utf8'))
    }
    entries.push(...parsed.entries)
    if (parsed.meta?.name && !meta.name) meta.name = parsed.meta.name
    if (parsed.meta?.homeUrl && !meta.homeUrl) meta.homeUrl = parsed.meta.homeUrl
  }

  const dataset = buildReferenceDataset(entries, {
    name: options.name ?? meta.name ?? 'Reference',
    homeUrl: options.homeUrl ?? meta.homeUrl,
    category: options.category,
  })
  const problems = validateReferenceDataset(dataset)
  if (problems.length > 0) {
    for (const problem of problems) io.stderr.write(`reference: ${problem}\n`)
    return 1
  }
  const serialized = serializeReferenceDataset(dataset)
  const urls = collectReferenceUrls(dataset)
  const urlsSerialized = `${JSON.stringify(urls, null, 2)}\n`

  if (options.check) {
    if (!options.out) throw new Error('--check requires --out')
    const absoluteOut = resolve(options.out)
    const existing = existsSync(absoluteOut) ? readFileSync(absoluteOut, 'utf8') : null
    let stale = existing !== serialized
    if (stale) {
      io.stderr.write(`build-reference: ${options.out} is missing or out of date; re-run without --check\n`)
    }
    if (options.urlsPath) {
      const absoluteUrls = resolve(options.urlsPath)
      const existingUrls = existsSync(absoluteUrls) ? readFileSync(absoluteUrls, 'utf8') : null
      if (existingUrls !== urlsSerialized) {
        io.stderr.write(`build-reference: ${options.urlsPath} is missing or out of date\n`)
        stale = true
      }
    }
    return stale ? 1 : 0
  }

  if (options.out) {
    const absoluteOut = resolve(options.out)
    if (!existsSync(dirname(absoluteOut))) mkdirSync(dirname(absoluteOut), { recursive: true })
    writeFileSync(absoluteOut, serialized)
    if (options.urls) {
      if (options.urlsPath) {
        const absoluteUrls = resolve(options.urlsPath)
        if (!existsSync(dirname(absoluteUrls))) mkdirSync(dirname(absoluteUrls), { recursive: true })
        writeFileSync(absoluteUrls, urlsSerialized)
      } else {
        for (const url of urls) io.stdout.write(`${url}\n`)
      }
    }
  } else if (options.urls) {
    if (options.urlsPath) {
      const absoluteUrls = resolve(options.urlsPath)
      if (!existsSync(dirname(absoluteUrls))) mkdirSync(dirname(absoluteUrls), { recursive: true })
      writeFileSync(absoluteUrls, urlsSerialized)
    } else {
      for (const url of urls) io.stdout.write(`${url}\n`)
    }
  } else {
    io.stdout.write(serialized)
  }
  return 0
}

function isMain() {
  return process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
}

if (isMain()) {
  try {
    process.exitCode = run(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`build-reference: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
