#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const skip = new Set(['.git', 'node_modules', 'data', 'dist', 'coverage', '.next', '.turbo'])
const findings = []
let checked = 0

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skip.has(entry.name)) continue
      walk(full)
      continue
    }
    if (!entry.isFile()) continue
    if (!entry.name.endsWith('.md') && entry.name !== 'llms.txt') continue
    checked += 1
    const file = relative(root, full)
    const text = readFileSync(full, 'utf8')
    for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      let target = match[1].trim()
      if (!target || /^(https?:|mailto:|#)/.test(target)) continue
      target = target.split('#')[0]
      if (!target) continue
      const resolved = resolve(dir, target)
      if (!resolved.startsWith(root + '/')) {
        findings.push(`${file}: link escapes the repository: ${target}`)
        continue
      }
      try {
        statSync(resolved)
      } catch {
        findings.push(`${file}: missing link target: ${target}`)
      }
    }
  }
}

walk(root)

if (findings.length > 0) {
  console.log(`FAIL  ${findings.length} broken link(s) in ${checked} file(s)`)
  for (const finding of findings) console.log(`      ${finding}`)
  process.exit(1)
}
console.log(`PASS  checked ${checked} markdown file(s); all relative links resolve`)
