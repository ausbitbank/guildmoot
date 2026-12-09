import type { ReferenceEntry } from './types'

/**
 * Ranking for `/lookup`. Deliberately pure so it is cheap to test: no
 * discord.js imports, no I/O, no caches.
 */

const EXACT_ID = 100
const EXACT_TITLE = 95
const EXACT_ALIAS = 90
const TITLE_PREFIX = 80
const ID_PREFIX = 75
const ALIAS_PREFIX = 70
const TITLE_CONTAINS = 60
const CATEGORY_MATCH = 50
const SUMMARY_CONTAINS = 40

/** Matches at or above this score are treated as a confident single answer. */
export const CONFIDENT_SCORE = 80

export interface RankedEntry {
  entry: ReferenceEntry
  score: number
}

function normalise(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function scoreEntry(entry: ReferenceEntry, term: string): number {
  const id = normalise(entry.id)
  const title = normalise(entry.title)
  const aliases = (entry.aliases ?? []).map(normalise)
  const category = normalise(entry.category)
  const summary = normalise(entry.summary ?? '')

  if (id === term) return EXACT_ID
  if (title === term) return EXACT_TITLE
  if (aliases.includes(term)) return EXACT_ALIAS
  if (title.startsWith(term)) return TITLE_PREFIX
  if (id.startsWith(term)) return ID_PREFIX
  if (aliases.some((alias) => alias.startsWith(term))) return ALIAS_PREFIX
  if (title.includes(term)) return TITLE_CONTAINS
  if (category === term) return CATEGORY_MATCH
  if (aliases.some((alias) => alias.includes(term))) return TITLE_CONTAINS
  if (summary.includes(term)) return SUMMARY_CONTAINS
  return 0
}

/** All scoring entries, best first, ties broken by title for stable output. */
export function rankEntries(entries: ReferenceEntry[], query: string): RankedEntry[] {
  const term = normalise(query)
  if (!term) return []

  const collect = (candidate: string): RankedEntry[] => {
    const ranked: RankedEntry[] = []
    for (const entry of entries) {
      const score = scoreEntry(entry, candidate)
      if (score > 0) ranked.push({ entry, score })
    }
    return ranked
  }

  let ranked = collect(term)
  // "bakeries" should still find "Bakery"; only fall back when nothing matched.
  if (ranked.length === 0) {
    for (const candidate of singularCandidates(term)) {
      ranked = collect(candidate)
      if (ranked.length > 0) break
    }
  }

  ranked.sort((left, right) => right.score - left.score || left.entry.title.localeCompare(right.entry.title))
  return ranked
}

/** Cheap English plural handling for lookups typed in a hurry. */
export function singularCandidates(term: string): string[] {
  if (term.endsWith('ies') && term.length > 4) return [`${term.slice(0, -3)}y`]
  if (/(ses|xes|zes|ches|shes)$/.test(term) && term.length > 4) return [term.slice(0, -2)]
  if (term.endsWith('s') && !term.endsWith('ss') && term.length > 3) return [term.slice(0, -1)]
  return []
}

export type LookupResult =
  | { kind: 'entry'; entry: ReferenceEntry }
  | { kind: 'list'; entries: ReferenceEntry[] }
  | { kind: 'none' }

/**
 * One confident hit wins; several equally strong hits are ambiguous and come
 * back as a short list. Weak hits never win silently.
 */
export function resolveLookup(entries: ReferenceEntry[], query: string, listLimit = 8): LookupResult {
  const ranked = rankEntries(entries, query)
  if (ranked.length === 0) return { kind: 'none' }

  const best = ranked[0]!.score
  const top = ranked.filter((item) => item.score === best)
  if (best >= CONFIDENT_SCORE) {
    if (top.length === 1) return { kind: 'entry', entry: top[0]!.entry }
    return { kind: 'list', entries: top.slice(0, listLimit).map((item) => item.entry) }
  }

  return { kind: 'list', entries: ranked.slice(0, listLimit).map((item) => item.entry) }
}

/** Autocomplete choices: same order as `/lookup`, capped by Discord at 25. */
export function lookupChoices(entries: ReferenceEntry[], query: string, limit = 25): ReferenceEntry[] {
  const term = normalise(query)
  if (!term) return entries.slice(0, limit)
  return rankEntries(entries, term)
    .slice(0, limit)
    .map((item) => item.entry)
}

export function entryLabel(entry: ReferenceEntry): string {
  return [entry.category, entry.group].filter(Boolean).join(' · ')
}
