import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { faqChoices, parseFaq, refreshCopy } from '../src/faq'
import { loadedPreset, preset } from './helpers/fake-guild'

const COPY = `# Questions

Intro text that is ignored.

## How do I install it?

Run \`bun install\` and then follow the guide.

It takes a minute.

## Where do I report a bug?

Use \`/report\` or open a thread in the help channel.

## How do I install it?

A duplicate heading still gets its own id.
`

describe('faq', () => {
  test('parses questions and multi-line answers', () => {
    const entries = parseFaq(COPY)
    expect(entries).toHaveLength(3)
    expect(entries[0]?.question).toBe('How do I install it?')
    expect(entries[0]?.answer).toContain('bun install')
    expect(entries[0]?.answer).toContain('It takes a minute.')
    expect(entries[1]?.question).toBe('Where do I report a bug?')
  })

  test('gives duplicate headings distinct ids', () => {
    const entries = parseFaq(COPY)
    const ids = new Set(entries.map((entry) => entry.id))
    expect(ids.size).toBe(entries.length)
    expect(entries[2]?.id).not.toBe(entries[0]?.id)
  })

  test('ignores heading-less text and empty answers', () => {
    expect(parseFaq('Just prose without headings.')).toEqual([])
    expect(parseFaq('## Empty\n\n## Real\n\nAn answer.')).toHaveLength(1)
  })

  test('limits select choices to 25', () => {
    const many = Array.from({ length: 30 }, (_, index) => `## Question ${index}\n\nAnswer ${index}`).join('\n\n')
    expect(faqChoices(parseFaq(many))).toHaveLength(25)
  })

  test('reloads copy files when their mtime changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guildmoot-faq-'))
    try {
      const file = join(dir, 'faq.md')
      writeFileSync(file, '## First\n\nOriginal answer.')
      const loaded = loadedPreset(preset({ copy: { faq: 'faq.md' } }))
      loaded.dir = dir
      loaded.path = join(dir, 'preset.json')
      loaded.copy.set('faq', 'stale')

      refreshCopy(loaded, ['faq'])
      expect(loaded.copy.get('faq')).toContain('Original answer.')

      const later = new Date(Date.now() + 5_000)
      writeFileSync(file, '## First\n\nUpdated answer.')
      utimesSync(file, later, later)
      refreshCopy(loaded, ['faq'])
      expect(loaded.copy.get('faq')).toContain('Updated answer.')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
