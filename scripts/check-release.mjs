#!/usr/bin/env node
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkRelease, RELEASE_POLICY } from './lib/release.mjs'

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))

function repoRoot(value) {
  return resolve(value ?? process.env.GUILDMOOT_ROOT ?? defaultRoot)
}

function parseArgs(argv) {
  const args = { root: repoRoot(), json: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (value === '--json') args.json = true
    else if (value === '--help' || value === '-h') args.help = true
    else if (value.startsWith('--root=')) args.root = repoRoot(value.slice('--root='.length))
    else if (value === '--root') args.root = repoRoot(argv[++index])
    else if (value.startsWith('--independent=')) {
      args.policy = {
        ...(args.policy ?? {}),
        independent: value
          .slice('--independent='.length)
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      }
    } else if (value === '--independent') {
      args.policy = {
        ...(args.policy ?? {}),
        independent: String(argv[++index] ?? '')
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      }
    }
  }
  return args
}

function usage() {
  console.log(`Guildmoot release check

Verifies root/subpackage package versions, CHANGELOG section policy, and any
explicit version mentions in docs.

Policy:
  - Root package.json version must match the latest released CHANGELOG section.
  - CHANGELOG headings are "Unreleased" (optional, first) or "X.Y.Z — YYYY-MM-DD"
    in descending version order with non-empty bodies.
  - reference/ and sources/ package versions are explicitly independent by
    policy; all other subpackages must match the root version.
  - Version mentions in docs (badges, "version: X.Y.Z", guildmoot@X.Y.Z) must
    match the root version, or the matching independent package version when
    the package name is given.

Usage:
  node scripts/check-release.mjs
  node scripts/check-release.mjs --json
  node scripts/check-release.mjs --root <dir>
  node scripts/check-release.mjs --independent=reference,sources

Independent packages: ${RELEASE_POLICY.independent.join(', ')}
`)
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return 0
  }
  const report = checkRelease(args.root, args.policy ? { policy: args.policy } : {})
  if (args.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(
      `Release check (root ${report.rootVersion ?? 'unknown'}; versions: ${Object.entries(report.versions)
        .map(([name, version]) => `${name}=${version}`)
        .join(', ')})`,
    )
    if (report.ok) {
      console.log('PASS  package versions, CHANGELOG policy, and docs version references are consistent')
    } else {
      console.log(`FAIL  ${report.errors.length} release policy error(s)`)
    }
    for (const warning of report.warnings) console.log(`      warn  ${warning}`)
    for (const error of report.errors) console.log(`      error ${error}`)
    console.log(
      `Policy: independent = ${report.policy.independent.length > 0 ? report.policy.independent.join(', ') : '(none)'}`,
    )
  }
  return report.ok ? 0 : 1
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
