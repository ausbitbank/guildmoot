// Canonical placeholders shipped in preset copy. Keep this list in sync with
// the table in presets/README.md; tests/contracts.test.mjs checks the table.
export const PLACEHOLDERS = [
  { key: 'PROJECT', placeholder: '[PROJECT]', meaning: 'Project or product name' },
  { key: 'SERVER', placeholder: '[SERVER]', meaning: 'Server name' },
  { key: 'CREATOR', placeholder: '[CREATOR]', meaning: 'Creator or host name' },
  { key: 'GAME / GROUP', placeholder: '[GAME / GROUP]', meaning: 'Game, clan, or group' },
  { key: 'DOCS LINK', placeholder: '[DOCS LINK]', meaning: 'Canonical documentation URL' },
  { key: 'SITE LINK', placeholder: '[SITE LINK]', meaning: 'Canonical website URL' },
  { key: 'STATUS LINK', placeholder: '[STATUS LINK]', meaning: 'Canonical status page URL' },
  { key: 'CODE LINK', placeholder: '[CODE LINK]', meaning: 'Source repository URL' },
  { key: 'SUPPORT LINK', placeholder: '[SUPPORT LINK]', meaning: 'Support or help URL' },
  { key: 'RESPONSE TARGET', placeholder: '[RESPONSE TARGET]', meaning: 'Support response commitment' },
  { key: 'TIMEZONE', placeholder: '[TIMEZONE]', meaning: 'Community timezone' },
  { key: 'PLACEHOLDER', placeholder: '[PLACEHOLDER]', meaning: 'Unknown fact to replace before publishing' },
]

export const PLACEHOLDER_KEYS = PLACEHOLDERS.map((entry) => entry.key)

const byKey = new Map(PLACEHOLDERS.map((entry) => [entry.key, entry]))
const byLookup = new Map()
for (const entry of PLACEHOLDERS) {
  byLookup.set(entry.key.toUpperCase(), entry.key)
  byLookup.set(entry.key.replace(/\s*\/\s*/g, '/').toUpperCase(), entry.key)
  byLookup.set(entry.key.replace(/\s*\/\s*/g, ' / ').toUpperCase(), entry.key)
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const ANY_PLACEHOLDER = /\[([A-Z0-9][A-Z0-9 /_-]{1,40})\]/g

/** Normalize a user-supplied placeholder name to its canonical key, or null. */
export function normalizePlaceholderKey(name) {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
  return byLookup.get(cleaned) ?? null
}

export function placeholderDefinition(key) {
  const canonical = normalizePlaceholderKey(key)
  if (!canonical) {
    throw new Error(`Unknown placeholder "${String(key ?? '')}". Known placeholders: ${PLACEHOLDER_KEYS.join(', ')}`)
  }
  return byKey.get(canonical)
}

/** Parse one `--set KEY=value` argument. */
export function parsePlaceholderAssignment(input) {
  const text = String(input ?? '')
  const index = text.indexOf('=')
  if (index === -1) throw new Error(`Invalid placeholder assignment "${text}"; use KEY=value`)
  const rawKey = text.slice(0, index).trim()
  const value = text.slice(index + 1).trim()
  const key = normalizePlaceholderKey(rawKey)
  if (!key) {
    throw new Error(`Unknown placeholder "${rawKey}". Known placeholders: ${PLACEHOLDER_KEYS.join(', ')}`)
  }
  return { key, value }
}

/** Build a canonical key -> value map from an object or placeholder assignments. */
export function normalizePlaceholderValues(values = {}) {
  const normalized = {}
  for (const [rawKey, rawValue] of Object.entries(values ?? {})) {
    const key = normalizePlaceholderKey(rawKey)
    if (!key) continue
    if (rawValue !== undefined && rawValue !== null) normalized[key] = String(rawValue)
  }
  return normalized
}

/** Return canonical keys that appear in text, in canonical catalog order. */
export function findPlaceholders(text) {
  const source = String(text ?? '')
  const found = new Set()
  for (const match of source.matchAll(ANY_PLACEHOLDER)) {
    const key = normalizePlaceholderKey(match[1])
    if (key) found.add(key)
  }
  return PLACEHOLDER_KEYS.filter((key) => found.has(key))
}

/** Replace `[KEY]` tokens using canonical keys or placeholder spellings. */
export function substitutePlaceholders(text, values = {}) {
  const normalized = normalizePlaceholderValues(values)
  let result = String(text ?? '')
  for (const entry of PLACEHOLDERS) {
    if (!Object.hasOwn(normalized, entry.key)) continue
    result = result.replace(new RegExp(escapeRegex(entry.placeholder), 'g'), normalized[entry.key])
  }
  return result
}

/** Recursively substitute placeholders in JSON-like values. */
export function substitutePlaceholdersDeep(value, values = {}) {
  if (typeof value === 'string') return substitutePlaceholders(value, values)
  if (Array.isArray(value)) return value.map((item) => substitutePlaceholdersDeep(item, values))
  if (value && typeof value === 'object') {
    const result = {}
    for (const [key, item] of Object.entries(value)) {
      result[key] = substitutePlaceholdersDeep(item, values)
    }
    return result
  }
  return value
}

/**
 * Parse a project brief for `KEY=value` or `KEY: value` / `[KEY]: value`
 * placeholder assignments. The rest of the brief is preserved by callers.
 */
export function parseBriefPlaceholders(text) {
  const values = {}
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim().replace(/^[-*]\s+/, '')
    const match = /^\[?([A-Za-z][A-Za-z0-9 /_-]{1,40})\]?\s*[:=]\s*(.+)$/.exec(trimmed)
    if (!match) continue
    const key = normalizePlaceholderKey(match[1])
    if (!key) continue
    const value = match[2].trim()
    if (value) values[key] = value
  }
  return values
}

/** Collect unresolved known placeholders in preset string fields and copy files. */
export function findPresetPlaceholders(preset, readCopy) {
  const results = []
  const seen = new Set()
  const scan = (path, text) => {
    for (const key of findPlaceholders(text)) {
      const signature = `${path}:${key}`
      if (seen.has(signature)) continue
      seen.add(signature)
      results.push({ path, key, placeholder: byKey.get(key).placeholder })
    }
  }
  const walk = (value, path) => {
    if (typeof value === 'string') {
      scan(path, value)
    } else if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`))
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        walk(item, path ? `${path}.${key}` : key)
      }
    }
  }
  // Copy paths are relative file locations; scan referenced copy content under
  // its file path so reports match what users edit.
  const { copy, ...rest } = preset && typeof preset === 'object' ? preset : {}
  walk(rest, '')
  if (copy && typeof copy === 'object' && !Array.isArray(copy)) {
    for (const relative of Object.values(copy)) {
      if (typeof relative !== 'string') continue
      const content = readCopy?.(relative)
      if (typeof content === 'string') scan(relative, content)
    }
  }
  return results
}
