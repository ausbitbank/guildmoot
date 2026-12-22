import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'

/**
 * Parses the optional `copy.faq` markdown into short answers. The copy is a
 * plain document with `## Question` headings: everything until the next heading
 * is the answer. Keeping it in markdown means a human can edit it without
 * touching code, and `/faq` is only registered when the file exists.
 */

export const FAQ_PAGE_SIZE = 25

export interface FaqEntry {
  /** Stable id derived from the heading, used as the select-menu value. */
  id: string
  question: string
  answer: string
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

export function parseFaq(markdown: string): FaqEntry[] {
  const entries: FaqEntry[] = []
  const seen = new Set<string>()
  let question: string | undefined
  let body: string[] = []

  const flush = () => {
    const answer = body.join('\n').trim()
    if (!question || !answer) return
    let id = slug(question) || `q${entries.length + 1}`
    let suffix = 2
    while (seen.has(id)) id = `${slug(question) || 'question'}-${suffix++}`
    seen.add(id)
    entries.push({ id, question: question.trim(), answer })
  }

  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      flush()
      question = heading[1]!
      body = []
      continue
    }
    if (question) body.push(line)
  }
  flush()
  return entries
}

export function faqChoices(entries: FaqEntry[], limit = FAQ_PAGE_SIZE) {
  return entries.slice(0, limit).map((entry) => ({
    label: entry.question.slice(0, 100),
    value: entry.id,
  }))
}

const copyMtimes = new WeakMap<LoadedPreset, Map<string, number>>()

/**
 * Reload configured copy files when their mtime changes. Only works when the
 * preset declares the copy path (`preset.copy[key]`); inline or absent paths
 * are left untouched until restart.
 */
export function refreshCopy(loaded: LoadedPreset, keys: string[], log?: Logger): void {
  const dir = loaded.dir
  const copy = loaded.preset?.copy
  if (!dir || !copy) return
  let seen = copyMtimes.get(loaded)
  if (!seen) {
    seen = new Map()
    copyMtimes.set(loaded, seen)
  }
  for (const key of keys) {
    const relative = copy[key]
    if (typeof relative !== 'string' || !relative.trim()) continue
    const file = resolve(dir, relative)
    try {
      const stat = statSync(file)
      const previous = seen.get(key)
      if (previous === stat.mtimeMs) continue
      const content = readFileSync(file, 'utf8')
      loaded.copy.set(key, content)
      seen.set(key, stat.mtimeMs)
      if (previous !== undefined) log?.info(`Reloaded ${key} copy from ${relative}`)
    } catch (error) {
      if (seen.get(key) !== -1) {
        seen.set(key, -1)
        log?.warn(
          `Could not reload ${key} copy from ${relative}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }
}
