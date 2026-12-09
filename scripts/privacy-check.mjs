#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanText } from './lib/privacy.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const skipDirs = new Set(['.git', 'node_modules', 'dist', 'coverage', '.next', '.turbo', 'data'])
const skipExt = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz'])
const secretFiles = new Set(['.env', '.env.local', '.env.production'])
const secretExt = new Set(['.pem', '.key', '.p12', '.pfx'])

const denyArg = process.argv.find((value) => value.startsWith('--deny='))
const denylist = (denyArg ? denyArg.slice('--deny='.length) : process.env.PRIVACY_DENYLIST ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)

const findings = []
let scanned = 0

function isIgnored(full) {
  const result = spawnSync('git', ['-C', root, 'check-ignore', '-q', relative(root, full)], { stdio: 'ignore' })
  return result.status === 0
}

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue
      walk(full)
      continue
    }
    if (!entry.isFile()) continue

    const file = relative(root, full)
    if (secretFiles.has(entry.name) || secretExt.has(extname(entry.name).toLowerCase())) {
      // A local, gitignored .env is expected during a live deployment. A
      // tracked secret file is the problem, and the file name is enough.
      if (!isIgnored(full)) findings.push({ file, line: 1, column: 1, kind: 'secret-file', preview: entry.name })
      continue
    }
    if (skipExt.has(extname(entry.name).toLowerCase())) continue

    let buffer
    try {
      if (statSync(full).size > 2_000_000) continue
      buffer = readFileSync(full)
    } catch {
      continue
    }
    if (buffer.includes(0)) continue
    scanned += 1
    const text = buffer.toString('utf8')
    for (const finding of scanText(text, { denylist })) {
      findings.push({ file, ...finding })
    }
  }
}

walk(root)

if (denylist.length > 0) {
  console.log(`Denylist terms: ${denylist.length}`)
}

if (findings.length === 0) {
  console.log(`PASS  scanned ${scanned} text file(s); no private material found`)
  process.exit(0)
}

console.log(`FAIL  ${findings.length} finding(s) in ${scanned} scanned file(s)`)
for (const finding of findings) {
  console.log(`      ${finding.file}:${finding.line}:${finding.column}  ${finding.kind}  ${finding.preview}`)
}
console.log('')
console.log('Remove the material, or pass --deny=term1,term2 to check project-specific terms.')
process.exit(1)
