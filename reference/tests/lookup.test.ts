import { describe, expect, test } from 'bun:test'
import { entryLabel, lookupChoices, rankEntries, resolveLookup } from '../src/lookup'
import { entryEmbed, listEmbed, missEmbed } from '../src/lookup-view'
import type { ReferenceDataset, ReferenceEntry } from '../src/types'

const entries: ReferenceEntry[] = [
  {
    id: 'bakery',
    title: 'Bakery',
    category: 'Building',
    group: 'Processing',
    summary: 'Bakes bread from flour.',
    facts: [
      { label: 'Cost', value: '150 denarii' },
      { label: 'Workers', value: '6' },
    ],
    url: 'https://example.test/bakery',
    image: 'https://example.test/bakery.png',
    aliases: ['bakeries'],
  },
  { id: 'bread', title: 'Bread', category: 'Good', summary: 'A staple food.' },
  { id: 'bread-production-chain', title: 'Bread production chain', category: 'Production chain' },
  { id: 'mill', title: 'Mill', category: 'Building', group: 'Processing' },
  { id: 'mars', title: 'Mars', category: 'God', aliases: ['god of war'] },
]

const dataset: ReferenceDataset = {
  name: 'Example reference',
  homeUrl: 'https://example.test/',
  entries,
}

describe('lookup ranking', () => {
  test('matches an exact id first', () => {
    expect(resolveLookup(entries, 'bakery')).toEqual({ kind: 'entry', entry: entries[0]! })
  })

  test('is case and whitespace insensitive', () => {
    expect(resolveLookup(entries, '  BAKERY  ')).toMatchObject({ kind: 'entry', entry: { id: 'bakery' } })
  })

  test('matches an alias', () => {
    expect(resolveLookup(entries, 'bakeries')).toMatchObject({ kind: 'entry', entry: { id: 'bakery' } })
    expect(resolveLookup(entries, 'God of War')).toMatchObject({ kind: 'entry', entry: { id: 'mars' } })
  })

  test('falls back to a short list when several entries match', () => {
    const result = resolveLookup(entries, 'brea')
    expect(result.kind).toBe('list')
    if (result.kind !== 'list') throw new Error('expected a list')
    expect(result.entries.map((entry) => entry.id)).toEqual(['bread', 'bread-production-chain'])
  })

  test('resolves an exact id even when a longer id shares the prefix', () => {
    expect(resolveLookup(entries, 'bread')).toMatchObject({ kind: 'entry', entry: { id: 'bread' } })
  })

  test('accepts a plain plural when nothing else matches', () => {
    const gods = [...entries.filter((entry) => entry.id !== 'mars'), { id: 'god', title: 'Deity', category: 'God' }]
    expect(resolveLookup(gods, 'gods')).toMatchObject({ kind: 'entry', entry: { id: 'god' } })
  })

  test('returns a list for a category name', () => {
    const result = resolveLookup(entries, 'building')
    expect(result.kind).toBe('list')
    if (result.kind !== 'list') throw new Error('expected a list')
    expect(result.entries.map((entry) => entry.id).sort()).toEqual(['bakery', 'mill'])
  })

  test('returns none for an unrelated term', () => {
    expect(resolveLookup(entries, 'aqueduct of nowhere')).toEqual({ kind: 'none' })
    expect(resolveLookup(entries, '   ')).toEqual({ kind: 'none' })
  })

  test('caps the list so a broad term stays readable', () => {
    const busy = Array.from({ length: 30 }, (_, index) => ({
      id: `house-${index}`,
      title: `House ${index}`,
      category: 'Building',
    }))
    const result = resolveLookup(busy, 'house', 5)
    expect(result.kind).toBe('list')
    if (result.kind !== 'list') throw new Error('expected a list')
    expect(result.entries).toHaveLength(5)
  })

  test('ranks stronger matches above weaker ones', () => {
    const ranked = rankEntries(entries, 'mill')
    expect(ranked[0]?.entry.id).toBe('mill')
  })

  test('prefers a title prefix over a summary mention', () => {
    const ranked = rankEntries(entries, 'bread')
    expect(ranked[0]?.entry.id).toBe('bread')
    expect(ranked.at(-1)?.entry.id).toBe('bakery')
  })

  test('offers autocomplete choices and respects the cap', () => {
    expect(lookupChoices(entries, 'ba')[0]?.id).toBe('bakery')
    expect(lookupChoices(entries, '')).toHaveLength(entries.length)
    expect(lookupChoices(entries, '', 2)).toHaveLength(2)
    expect(lookupChoices(entries, 'zzz')).toHaveLength(0)
  })

  test('labels an entry with its category and group', () => {
    expect(entryLabel(entries[0]!)).toBe('Building · Processing')
    expect(entryLabel(entries[1]!)).toBe('Good')
  })
})

describe('lookup rendering', () => {
  test('builds an entry card with facts, link, image, and footer', () => {
    const embed = entryEmbed(entries[0]!, dataset).toJSON()
    expect(embed.title).toBe('Bakery')
    expect(embed.description).toBe('Bakes bread from flour.')
    expect(embed.url).toBe('https://example.test/bakery')
    expect(embed.thumbnail?.url).toBe('https://example.test/bakery.png')
    expect(embed.fields?.map((field) => field.name)).toEqual(['Cost', 'Workers'])
    expect(embed.fields?.[0]?.value).toBe('150 denarii')
    expect(embed.footer?.text).toBe('Building · Processing · Example reference')
  })

  test('omits optional pieces instead of sending empty values', () => {
    const embed = entryEmbed(entries[1]!, dataset).toJSON()
    expect(embed.url).toBeUndefined()
    expect(embed.thumbnail).toBeUndefined()
    expect(embed.fields).toBeUndefined()
  })

  test('truncates a long summary to the embed limit', () => {
    const embed = entryEmbed({ id: 'x', title: 'X', category: 'Topic', summary: 'y'.repeat(3000) }, dataset).toJSON()
    expect(embed.description?.length).toBe(2000)
  })

  test('lists matches as links with their category', () => {
    const embed = listEmbed('bread', [entries[0]!, entries[1]!], dataset).toJSON()
    expect(embed.title).toBe('Matches for “bread”')
    expect(embed.description).toContain('[Bakery](https://example.test/bakery)')
    expect(embed.description).toContain('**Bread**')
    expect(embed.description).toContain('Building · Processing')
  })

  test('explains a miss and points at the reference home', () => {
    const embed = missEmbed('nothing', dataset).toJSON()
    expect(embed.title).toBe('No match')
    expect(embed.description).toContain('nothing')
    expect(embed.description).toContain('https://example.test/')
  })
})
