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

function mask(value) {
  const text = String(value)
  if (text.length <= 8) return `${text.slice(0, 2)}…`
  return `${text.slice(0, 4)}…${text.slice(-2)}`
}

/**
 * Scan text for material that must never be committed: real Discord IDs,
 * invite links, webhooks, tokens, private keys, and populated secret
 * assignments. Optional denylist terms are matched case-insensitively as
 * whole words.
 *
 * Matches are masked so a report does not itself leak the secret.
 */
export function scanText(text, options = {}) {
  const denylist = (options.denylist ?? []).filter(Boolean)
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
