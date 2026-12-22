import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, resolve, sep } from 'node:path'

export const REFERENCE_LIMITS = {
  nameMin: 1,
  nameMax: 80,
  idPattern: /^[a-z0-9][a-z0-9-]{0,63}$/,
  titleMax: 200,
  categoryMax: 60,
  groupMax: 60,
  summaryMax: 2000,
  factsMax: 20,
  factLabelMax: 256,
  factValueMax: 1024,
  aliasesMax: 10,
  aliasMax: 100,
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export function isHttpUrl(value) {
  if (typeof value !== 'string') return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

/** Validate a parsed reference dataset, mirroring reference/src/preset.ts. */
export function validateReferenceDataset(dataset) {
  const problems = []
  if (!isObject(dataset)) return ['reference must be an object']
  const allowedTop = new Set(['$schema', 'schemaVersion', 'name', 'homeUrl', 'entries'])
  for (const key of Object.keys(dataset)) {
    if (!allowedTop.has(key)) problems.push(`reference: unknown field "${key}"`)
  }
  if (dataset.$schema !== undefined && typeof dataset.$schema !== 'string') {
    problems.push('reference.$schema must be a string')
  }
  if (!nonEmptyString(dataset.name)) {
    problems.push('reference.name is required')
  } else if ([...dataset.name].length > REFERENCE_LIMITS.nameMax) {
    problems.push(`reference.name must be at most ${REFERENCE_LIMITS.nameMax} characters`)
  }
  if (dataset.schemaVersion !== undefined && dataset.schemaVersion !== 1) {
    problems.push('reference.schemaVersion must be 1')
  }
  if (dataset.homeUrl !== undefined && !isHttpUrl(dataset.homeUrl)) {
    problems.push('reference.homeUrl must be an absolute http(s) URL')
  }
  if (!Array.isArray(dataset.entries) || dataset.entries.length === 0) {
    problems.push('reference.entries must be a non-empty array')
    return problems
  }

  const ids = new Set()
  dataset.entries.forEach((entry, index) => {
    if (!isObject(entry)) {
      problems.push(`reference entry ${index + 1} must be an object`)
      return
    }
    const allowedEntry = new Set(['id', 'title', 'category', 'group', 'summary', 'facts', 'url', 'image', 'aliases'])
    for (const key of Object.keys(entry)) {
      if (!allowedEntry.has(key)) {
        problems.push(`reference entry "${entry.id ?? index + 1}": unknown field "${key}"`)
      }
    }
    if (!nonEmptyString(entry.id)) {
      problems.push('reference entry is missing an id')
      return
    }
    const id = entry.id
    if (!REFERENCE_LIMITS.idPattern.test(id)) {
      problems.push(`reference entry "${id}" id must be lowercase kebab-case`)
    }
    if (ids.has(id)) problems.push(`reference has a duplicate id "${id}"`)
    ids.add(id)
    if (!nonEmptyString(entry.title)) {
      problems.push(`reference entry "${id}" is missing a title`)
    } else if ([...entry.title].length > REFERENCE_LIMITS.titleMax) {
      problems.push(`reference entry "${id}" title is too long (max ${REFERENCE_LIMITS.titleMax})`)
    }
    if (!nonEmptyString(entry.category)) {
      problems.push(`reference entry "${id}" is missing a category`)
    } else if ([...entry.category].length > REFERENCE_LIMITS.categoryMax) {
      problems.push(`reference entry "${id}" category is too long (max ${REFERENCE_LIMITS.categoryMax})`)
    }
    if (entry.group !== undefined) {
      if (typeof entry.group !== 'string') {
        problems.push(`reference entry "${id}" group must be a string`)
      } else if ([...entry.group].length > REFERENCE_LIMITS.groupMax) {
        problems.push(`reference entry "${id}" group is too long (max ${REFERENCE_LIMITS.groupMax})`)
      }
    }
    if (entry.summary !== undefined) {
      if (typeof entry.summary !== 'string') {
        problems.push(`reference entry "${id}" summary must be a string`)
      } else if ([...entry.summary].length > REFERENCE_LIMITS.summaryMax) {
        problems.push(`reference entry "${id}" summary is too long (max ${REFERENCE_LIMITS.summaryMax})`)
      }
    }
    if (entry.url !== undefined && !isHttpUrl(entry.url)) {
      problems.push(`reference entry "${id}" url must be an absolute http(s) URL`)
    }
    if (entry.image !== undefined && !isHttpUrl(entry.image)) {
      problems.push(`reference entry "${id}" image must be an absolute http(s) URL`)
    }
    if (entry.aliases !== undefined) {
      if (!Array.isArray(entry.aliases) || entry.aliases.some((alias) => !nonEmptyString(alias))) {
        problems.push(`reference entry "${id}" aliases must be non-empty strings`)
      } else if (entry.aliases.length > REFERENCE_LIMITS.aliasesMax) {
        problems.push(`reference entry "${id}" aliases must have at most ${REFERENCE_LIMITS.aliasesMax} items`)
      } else if (entry.aliases.some((alias) => [...alias].length > REFERENCE_LIMITS.aliasMax)) {
        problems.push(`reference entry "${id}" aliases must be at most ${REFERENCE_LIMITS.aliasMax} characters`)
      }
    }
    if (entry.facts !== undefined) {
      if (!Array.isArray(entry.facts)) {
        problems.push(`reference entry "${id}" facts must be an array`)
      } else if (entry.facts.length > REFERENCE_LIMITS.factsMax) {
        problems.push(`reference entry "${id}" facts must have at most ${REFERENCE_LIMITS.factsMax} items`)
      } else {
        entry.facts.forEach((fact, factIndex) => {
          if (isObject(fact)) {
            for (const key of Object.keys(fact)) {
              if (key !== 'label' && key !== 'value') {
                problems.push(`reference entry "${id}" fact ${factIndex + 1}: unknown field "${key}"`)
              }
            }
          }
          if (!isObject(fact) || !nonEmptyString(fact.label) || !nonEmptyString(fact.value)) {
            problems.push(`reference entry "${id}" fact ${factIndex + 1} needs a label and a value`)
            return
          }
          if ([...fact.label].length > REFERENCE_LIMITS.factLabelMax) {
            problems.push(
              `reference entry "${id}" fact ${factIndex + 1} label is too long (max ${REFERENCE_LIMITS.factLabelMax})`,
            )
          }
          if ([...fact.value].length > REFERENCE_LIMITS.factValueMax) {
            problems.push(
              `reference entry "${id}" fact ${factIndex + 1} value is too long (max ${REFERENCE_LIMITS.factValueMax})`,
            )
          }
        })
      }
    }
  })
  return problems
}

export function resolveContainedPath(dir, relative) {
  const base = resolve(dir)
  const full = resolve(base, relative)
  return full === base || full.startsWith(base + sep) ? full : null
}

/** Load and validate `reference` from a preset folder. */
export function loadReferenceDataset(dir, relative) {
  const problems = []
  const full = resolveContainedPath(dir, relative)
  if (!full) {
    problems.push(`reference escapes the preset folder: ${relative}`)
    return { dataset: undefined, problems }
  }
  if (!existsSync(full) || !statSync(full).isFile()) {
    problems.push(`reference file is missing: ${relative}`)
    return { dataset: undefined, problems }
  }
  let dataset
  try {
    dataset = JSON.parse(readFileSync(full, 'utf8'))
  } catch (error) {
    problems.push(`reference is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
    return { dataset: undefined, problems }
  }
  problems.push(...validateReferenceDataset(dataset))
  return { dataset, problems }
}

export function collectReferenceUrls(dataset) {
  const urls = new Set()
  if (dataset?.homeUrl) urls.add(dataset.homeUrl)
  for (const entry of dataset?.entries ?? []) {
    if (entry?.url) urls.add(entry.url)
    if (entry?.image) urls.add(entry.image)
  }
  return [...urls].sort()
}

function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim().length > 0))
}

function splitList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  if (typeof value !== 'string') return []
  return value
    .split(/\s*(?:\||;|\n)\s*/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function parseMaybeJson(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return undefined
    }
  }
  return undefined
}

function csvRowsToEntries(rows) {
  if (rows.length === 0) return []
  const headers = rows[0].map((header) => header.trim().toLowerCase())
  const records = rows.slice(1)
  return records.map((cells) => {
    const raw = {}
    headers.forEach((header, index) => {
      if (header) raw[header] = (cells[index] ?? '').trim()
    })
    const entry = {}
    if (raw.id) entry.id = raw.id
    if (raw.title) entry.title = raw.title
    if (raw.category) entry.category = raw.category
    if (raw.group) entry.group = raw.group
    if (raw.summary) entry.summary = raw.summary
    if (raw.url) entry.url = raw.url
    if (raw.image) entry.image = raw.image
    if (raw.aliases) entry.aliases = splitList(raw.aliases)
    if (raw.facts) {
      const parsed = parseMaybeJson(raw.facts)
      if (Array.isArray(parsed)) entry.facts = parsed
    }
    const factMap = new Map()
    for (const [key, value] of Object.entries(raw)) {
      if (!value) continue
      let number
      let part
      const trailing = /^fact_(\d+)_(label|value)$/.exec(key)
      const leading = /^fact_(label|value)_(\d+)$/.exec(key)
      if (trailing) {
        number = trailing[1]
        part = trailing[2]
      } else if (leading) {
        part = leading[1]
        number = leading[2]
      } else {
        continue
      }
      const fact = factMap.get(number) ?? {}
      fact[part] = value
      factMap.set(number, fact)
    }
    if (factMap.size > 0) {
      entry.facts = [...factMap.entries()]
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .map(([, fact]) => fact)
        .filter((fact) => fact.label && fact.value)
    }
    return entry
  })
}

function normalizeEntry(raw) {
  if (!isObject(raw)) return null
  const entry = {}
  if (raw.id !== undefined && raw.id !== '') entry.id = String(raw.id).trim()
  if (raw.title !== undefined) entry.title = String(raw.title).trim()
  if (raw.category !== undefined) entry.category = String(raw.category).trim()
  if (raw.group !== undefined && String(raw.group).trim()) entry.group = String(raw.group).trim()
  if (raw.summary !== undefined && String(raw.summary).trim()) entry.summary = String(raw.summary).trim()
  if (raw.url !== undefined && String(raw.url).trim()) entry.url = String(raw.url).trim()
  if (raw.image !== undefined && String(raw.image).trim()) entry.image = String(raw.image).trim()
  if (raw.aliases !== undefined) {
    const aliases = splitList(raw.aliases)
    if (aliases.length > 0) entry.aliases = [...new Set(aliases)]
  }
  if (raw.facts !== undefined) {
    if (Array.isArray(raw.facts)) {
      const facts = raw.facts
        .filter((fact) => isObject(fact) && String(fact.label ?? '').trim() && String(fact.value ?? '').trim())
        .map((fact) => ({ label: String(fact.label).trim(), value: String(fact.value).trim() }))
      if (facts.length > 0) entry.facts = facts
    }
  }
  return entry
}

export function slugifyId(value, maxLength = 64) {
  const slug = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '')
  return slug || 'entry'
}

function stableKey(value) {
  if (Array.isArray(value)) return `[${value.map((item) => stableKey(item)).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableKey(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

function shortHash(value) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

/** Parse one input file into raw reference entries plus optional metadata. */
export function readReferenceInput(path, text) {
  const extension = extname(path).toLowerCase()
  if (extension === '.csv') return { entries: csvRowsToEntries(parseCsv(text)) }
  if (extension === '.jsonl' || extension === '.ndjson') {
    const entries = []
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed)
        if (isObject(parsed) && parsed.meta === true) continue
        entries.push(parsed)
      } catch (error) {
        throw new Error(`${path}:${index + 1}: invalid JSONL: ${error.message}`)
      }
    }
    return { entries }
  }
  if (extension === '.json') {
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new Error(`${path}: invalid JSON: ${error.message}`)
    }
    if (Array.isArray(parsed)) return { entries: parsed }
    if (isObject(parsed) && Array.isArray(parsed.entries)) {
      return {
        entries: parsed.entries,
        meta: { name: parsed.name, homeUrl: parsed.homeUrl, schemaVersion: parsed.schemaVersion },
      }
    }
    if (isObject(parsed)) return { entries: [parsed] }
    throw new Error(`${path}: expected a JSON object or array of entries`)
  }
  if (extension === '.txt') {
    return {
      entries: text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const [title, url] = line.split(/\s*\|\s*/)
          return { title, ...(url ? { url } : {}) }
        }),
    }
  }
  throw new Error(`${path}: unsupported input extension "${extension || basename(path)}"`)
}

/**
 * Build a deterministic reference dataset from parsed entries.
 * Entries without ids get stable slugs derived from title/category; output is
 * sorted by id so reordering inputs never churns the file.
 */
export function buildReferenceDataset(entries, options = {}) {
  const category = options.category ?? 'General'
  const prepared = entries
    .map((raw) => normalizeEntry(raw))
    .filter((entry) => entry && entry.title)
    .map((entry) => ({
      ...entry,
      category: entry.category || category,
      aliases: entry.aliases ? [...new Set(entry.aliases)].sort() : undefined,
    }))
    .sort((a, b) =>
      compareStrings(
        `${a.title}\u0000${a.category}\u0000${a.id ?? ''}\u0000${stableKey(a)}`,
        `${b.title}\u0000${b.category}\u0000${b.id ?? ''}\u0000${stableKey(b)}`,
      ),
    )

  const used = new Set()
  for (const entry of prepared) {
    if (!entry.id) continue
    used.add(entry.id)
  }
  for (const entry of prepared) {
    if (entry.id) continue
    const base = slugifyId(entry.title)
    let candidate = base
    if (used.has(candidate)) {
      candidate = `${base.slice(0, 55)}-${shortHash(`${entry.title}|${entry.category}`).slice(0, 8)}`
      let counter = 2
      while (used.has(candidate)) {
        candidate = `${base.slice(0, 51)}-${shortHash(`${entry.title}|${entry.category}`).slice(0, 8)}-${counter}`
        counter += 1
      }
    }
    entry.id = candidate
    used.add(candidate)
  }

  for (const entry of prepared) {
    if (entry.aliases === undefined) delete entry.aliases
    if (entry.facts === undefined) delete entry.facts
  }

  // Duplicate explicit ids are left in place so validation reports them.
  const entriesSorted = prepared.sort((a, b) => compareStrings(a.id, b.id))
  const dataset = {
    schemaVersion: 1,
    name: options.name ?? 'Reference',
    ...(options.homeUrl ? { homeUrl: options.homeUrl } : {}),
    entries: entriesSorted,
  }
  return dataset
}

export function loadReferenceInputs(paths) {
  const entries = []
  const meta = {}
  for (const inputPath of paths) {
    const absolute = resolve(inputPath)
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      throw new Error(`Input file not found: ${inputPath}`)
    }
    const parsed = readReferenceInput(absolute, readFileSync(absolute, 'utf8'))
    entries.push(...parsed.entries)
    if (parsed.meta) {
      if (!meta.name && parsed.meta.name) meta.name = parsed.meta.name
      if (!meta.homeUrl && parsed.meta.homeUrl) meta.homeUrl = parsed.meta.homeUrl
    }
  }
  return { entries, meta }
}

export function serializeReferenceDataset(dataset) {
  return `${JSON.stringify(dataset, null, 2)}\n`
}

export function referenceDatasetFromFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}
