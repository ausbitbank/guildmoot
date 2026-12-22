import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'

const PATTERNS = [
  {
    kind: 'discord-snowflake',
    // Discord IDs are 17-20 digits. Version numbers and dates do not match.
    regex: /(?<!\d)\d{17,20}(?!\d)/g,
  },
  {
    kind: 'discord-invite',
    regex: /(?:discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]{2,}/gi,
  },
  {
    kind: 'discord-webhook',
    regex: /https:\/\/discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/gi,
  },
  {
    kind: 'bot-token',
    regex: /\b(?:Bot|Bearer)\s+[A-Za-z0-9._~+/=-]{20,}/g,
  },
  {
    kind: 'private-key',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    kind: 'secret-assignment',
    regex: /^[ \t]*[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)[ \t]*=[ \t]*\S+/gm,
  },
]

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Invite code from a discord.gg / discord.com/invite URL, or null. */
function inviteCode(value) {
  const match = /(?:discord\.gg|discord\.com\/invite)\/([A-Za-z0-9-]+)/i.exec(String(value))
  return match ? match[1] : null
}

function mask(value) {
  const text = String(value)
  if (text.length <= 8) return `${text.slice(0, 2)}…`
  return `${text.slice(0, 4)}…${text.slice(-2)}`
}

/**
 * Scan text for material that must never be committed: real Discord IDs,
 * invite links, webhooks, tokens, private keys, and populated secret
 * assignments. Optional denylist terms are matched case-insensitively as
 * whole words. `allowInvites` lists published invite codes that are allowed
 * on purpose; every other invite stays a finding.
 *
 * Matches are masked so a report does not itself leak the secret.
 */
export function scanText(text, options = {}) {
  const denylist = (options.denylist ?? []).filter(Boolean)
  const allowInvites = new Set((options.allowInvites ?? []).map(inviteCode).filter(Boolean))
  const findings = []
  const seen = new Set()

  const add = (line, column, kind, raw) => {
    const signature = `${line}:${column}:${kind}`
    if (seen.has(signature)) return
    seen.add(signature)
    findings.push({ line, column, kind, preview: mask(raw) })
  }

  for (const { kind, regex } of PATTERNS) {
    regex.lastIndex = 0
    for (const match of text.matchAll(regex)) {
      if (kind === 'discord-invite' && allowInvites.has(inviteCode(match[0]))) continue
      const index = match.index ?? 0
      const before = text.slice(0, index)
      const line = before.split('\n').length
      const column = index - before.lastIndexOf('\n')
      add(line, column, kind, match[0])
    }
  }

  for (const term of denylist) {
    const regex = new RegExp(`\\b${escapeRegex(term)}\\b`, 'gi')
    for (const match of text.matchAll(regex)) {
      const index = match.index ?? 0
      const before = text.slice(0, index)
      const line = before.split('\n').length
      const column = index - before.lastIndexOf('\n')
      add(line, column, 'denylisted-term', match[0])
    }
  }

  return findings.sort((a, b) => a.line - b.line || a.column - b.column)
}

export const privacyPatterns = PATTERNS

const DEFAULT_SKIP_DIRS = ['.git', 'node_modules', 'dist', 'coverage', '.next', '.turbo', 'data']
const DEFAULT_SKIP_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf', '.zip', '.gz']
const DEFAULT_SECRET_FILES = ['.env', '.env.local', '.env.production']
const DEFAULT_SECRET_EXT = ['.pem', '.key', '.p12', '.pfx']

function withStats(findings, scanned) {
  Object.defineProperty(findings, 'findings', { value: findings, enumerable: false })
  Object.defineProperty(findings, 'scanned', { value: scanned, enumerable: true })
  return findings
}

function gitIgnored(root, full) {
  const result = spawnSync('git', ['-C', root, 'check-ignore', '-q', relative(root, full)], {
    stdio: 'ignore',
  })
  return result.status === 0
}

function scanOptions(options = {}) {
  return {
    denylist: (options.denylist ?? []).filter(Boolean),
    allowInvites: options.allowInvites ?? [],
    skipDirs: new Set(options.skipDirs ?? DEFAULT_SKIP_DIRS),
    skipExt: new Set((options.skipExt ?? DEFAULT_SKIP_EXT).map((ext) => ext.toLowerCase())),
    secretFiles: new Set(options.secretFiles ?? DEFAULT_SECRET_FILES),
    secretExt: new Set((options.secretExt ?? DEFAULT_SECRET_EXT).map((ext) => ext.toLowerCase())),
  }
}

function scanOneFile(full, file, name, options, scanState) {
  const { skipExt, secretFiles, secretExt, denylist, allowInvites } = options
  const isIgnored = options.isIgnored ?? ((candidate) => gitIgnored(scanState.root, candidate))
  if (secretFiles.has(name) || secretExt.has(extname(name).toLowerCase())) {
    if (!isIgnored(full)) {
      scanState.findings.push({
        file,
        line: 1,
        column: 1,
        kind: 'secret-file',
        preview: name,
      })
    }
    return
  }
  if (skipExt.has(extname(name).toLowerCase())) return
  let buffer
  try {
    if (statSync(full).size > 2_000_000) return
    buffer = readFileSync(full)
  } catch {
    return
  }
  if (buffer.includes(0)) return
  scanState.scanned += 1
  const text = buffer.toString('utf8')
  for (const finding of scanText(text, { denylist, allowInvites })) {
    scanState.findings.push({ file, ...finding })
  }
}

/**
 * Recursively scan a directory (or a single file) for material that must never
 * be committed. File paths in findings are relative to `options.root` (which
 * defaults to the scanned directory). Returns an array of findings with
 * non-enumerable alias `.findings` and a `.scanned` count.
 */
export function scanDirectory(directory, options = {}) {
  const target = resolve(directory)
  if (!existsSync(target)) throw new Error(`Scan path not found: ${target}`)
  const root = resolve(options.root ?? (statSync(target).isDirectory() ? target : dirname(target)))
  const config = scanOptions(options)
  const state = { root, findings: [], scanned: 0 }
  if (options.isIgnored) config.isIgnored = options.isIgnored
  else config.isIgnored = (full) => gitIgnored(root, full)
  const relativeFile = (full) => relative(root, full).split(sep).join('/')

  if (!statSync(target).isDirectory()) {
    if (basename(target) !== '.DS_Store') {
      scanOneFile(target, relativeFile(target), basename(target), config, state)
    }
    return withStats(state.findings, state.scanned)
  }

  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (config.skipDirs.has(entry.name)) continue
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      scanOneFile(full, relativeFile(full), entry.name, config, state)
    }
  }
  walk(target)
  return withStats(state.findings, state.scanned)
}

/**
 * Scan the content staged in the git index (not the working tree). Useful as a
 * pre-commit privacy gate. Paths in findings are relative to `root`.
 */
export function scanStaged(root, options = {}) {
  const resolvedRoot = resolve(root)
  const config = scanOptions(options)
  const state = { root: resolvedRoot, findings: [], scanned: 0 }
  const listed = spawnSync('git', ['-C', resolvedRoot, 'diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
    encoding: 'utf8',
  })
  if (listed.error) throw listed.error
  if (listed.status !== 0) {
    throw new Error(
      `git diff --cached failed in ${resolvedRoot}: ${(listed.stderr ?? '').trim() || 'not a git repository?'}`,
    )
  }
  const paths = (listed.stdout ?? '').split('\0').filter(Boolean).sort()
  for (const file of paths) {
    const name = basename(file)
    if (config.secretFiles.has(name) || config.secretExt.has(extname(name).toLowerCase())) {
      state.findings.push({ file, line: 1, column: 1, kind: 'secret-file', preview: name })
      continue
    }
    if (config.skipExt.has(extname(name).toLowerCase())) continue
    const shown = spawnSync('git', ['-C', resolvedRoot, 'show', `:${file}`], {
      maxBuffer: 10_000_000,
    })
    if (shown.status !== 0) continue
    const buffer = shown.stdout
    if (!buffer || buffer.length > 2_000_000 || buffer.includes(0)) continue
    state.scanned += 1
    for (const finding of scanText(buffer.toString('utf8'), {
      denylist: config.denylist,
      allowInvites: config.allowInvites,
    })) {
      state.findings.push({ file, ...finding })
    }
  }
  return withStats(state.findings, state.scanned)
}
