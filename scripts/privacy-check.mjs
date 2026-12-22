#!/usr/bin/env node
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanDirectory, scanStaged } from './lib/privacy.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

const denyArg = process.argv.find((value) => value.startsWith('--deny='))
const denylist = (denyArg ? denyArg.slice('--deny='.length) : (process.env.PRIVACY_DENYLIST ?? ''))
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)

// The guildmoot support server is published in README.md on purpose and is
// the only invite link allowed. Anything else is still private material, so
// the default stays "no invite links".
const allowInvites = ['discord.gg/QZtjCyJwaf']

function parseArgs(argv) {
  const options = { paths: [], staged: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--staged') options.staged = true
    else if (value.startsWith('--path=')) options.paths.push(value.slice('--path='.length))
    else if (value === '--path') {
      const next = argv[index + 1]
      if (!next) throw new Error('--path requires a directory')
      options.paths.push(next)
      index += 1
    } else if (value === '--help' || value === '-h') options.help = true
    else if (value.startsWith('--deny=')) {
      // Handled together with PRIVACY_DENYLIST above.
    } else if (value.startsWith('-')) {
      throw new Error(`Unknown option: ${value}`)
    } else {
      options.paths.push(value)
    }
  }
  return options
}

function usage() {
  console.log(`Guildmoot privacy check

Scans the repository, a directory, or staged git files for material that must
never be committed: real Discord IDs, invites, webhooks, tokens, private keys,
populated secret assignments, and optional denylisted terms.

Usage:
  node scripts/privacy-check.mjs
  node scripts/privacy-check.mjs --path=presets/local-my-project
  node scripts/privacy-check.mjs --path path/to/dir --deny=term1,term2
  node scripts/privacy-check.mjs --staged
  PRIVACY_DENYLIST=term1,term2 npm run privacy
`)
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    usage()
    return 0
  }
  const findings = []
  let scanned = 0
  if (options.staged) {
    const stagedFindings = scanStaged(root, { denylist, allowInvites })
    findings.push(...stagedFindings)
    scanned += stagedFindings.scanned
  } else {
    const targets = options.paths.length > 0 ? options.paths.map((path) => resolve(path)) : [root]
    for (const target of targets) {
      const scanOptions = { denylist, allowInvites }
      // The default repository scan reports paths relative to the repo root
      // and honors gitignore for local-only files. Explicit --path targets
      // scan everything under the requested path (local presets are ignored
      // by git but still need privacy checks).
      if (options.paths.length === 0) {
        scanOptions.root = root
      } else {
        scanOptions.isIgnored = () => false
      }
      const result = scanDirectory(target, scanOptions)
      findings.push(...result)
      scanned += result.scanned
    }
  }

  if (denylist.length > 0) {
    console.log(`Denylist terms: ${denylist.length}`)
  }

  if (findings.length === 0) {
    const label = options.staged ? 'staged text file(s)' : 'text file(s)'
    console.log(`PASS  scanned ${scanned} ${label}; no private material found`)
    return 0
  }

  console.log(`FAIL  ${findings.length} finding(s) in ${scanned} scanned file(s)`)
  for (const finding of findings) {
    console.log(`      ${finding.file}:${finding.line}:${finding.column}  ${finding.kind}  ${finding.preview}`)
  }
  console.log('')
  console.log('Remove the material, or pass --deny=term1,term2 to check project-specific terms.')
  return 1
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
