import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PLACEHOLDERS } from '../scripts/lib/placeholders.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(relativePath) {
  return readFileSync(join(root, relativePath), 'utf8')
}

function shippedPresetIds() {
  const presetsDir = join(root, 'presets')
  return readdirSync(presetsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith('local-') &&
        existsSync(join(presetsDir, entry.name, 'preset.json')),
    )
    .map((entry) => entry.name)
    .sort()
}

function splitRow(line) {
  const trimmed = line.trim()
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  return inner.split('|').map((cell) => cell.trim())
}

function parseTable(markdown, headerPredicate) {
  const lines = markdown.split(/\r?\n/)
  const rows = []
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trim().startsWith('|')) continue
    const header = splitRow(lines[index])
    if (!headerPredicate(header)) continue
    let cursor = index + 1
    // Separator row consists of dashes/colons in every cell.
    if (cursor < lines.length && /^\s*\|[\s|:-]+\|\s*$/.test(lines[cursor])) cursor += 1
    for (; cursor < lines.length; cursor += 1) {
      if (!lines[cursor].trim().startsWith('|')) break
      rows.push(splitRow(lines[cursor]))
    }
    return { header, rows }
  }
  return { header: null, rows: [] }
}

function extractLinkTargets(text) {
  return [...text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1].trim())
}

test('root README preset table matches shipped preset folders', () => {
  const { header, rows } = parseTable(read('README.md'), (cells) => cells[0] === 'Preset')
  assert.ok(header, 'root README should contain a Preset table')
  const ids = new Set()
  for (const row of rows) {
    const match = /\]\(presets\/([^/)]+)\/\)/.exec(row[0])
    assert.ok(match, `preset table row should link to presets/<id>/: ${row[0]}`)
    ids.add(match[1])
    assert.ok(existsSync(join(root, 'presets', match[1], 'preset.json')), `missing ${match[1]}`)
  }
  assert.deepEqual([...ids].sort(), shippedPresetIds())
})

test('presets README choosing table matches shipped preset folders', () => {
  const { header, rows } = parseTable(read('presets/README.md'), (cells) => cells[1] === 'Start with')
  assert.ok(header, 'presets/README.md should contain a choosing table')
  const ids = new Set()
  for (const row of rows) {
    const match = /^`([a-z0-9-]+)`$/.exec(row[1] ?? '')
    assert.ok(match, `choosing table row should name one preset: ${row[1]}`)
    ids.add(match[1])
  }
  assert.deepEqual([...ids].sort(), shippedPresetIds())
})

test('presets README placeholder table matches the canonical placeholder catalog', () => {
  const { header, rows } = parseTable(
    read('presets/README.md'),
    (cells) => cells[0] === 'Placeholder' && cells[1] === 'Meaning',
  )
  assert.ok(header, 'presets/README.md should contain a Placeholder table')
  const placeholders = rows.map((row) => {
    const match = /^`(\[[A-Z0-9 /_-]+\])`$/.exec(row[0] ?? '')
    assert.ok(match, `placeholder cell should be a code span: ${row[0]}`)
    assert.ok(row[1] && row[1].length > 0, `placeholder ${row[0]} needs a meaning`)
    return match[1]
  })
  assert.deepEqual(
    [...new Set(placeholders)],
    PLACEHOLDERS.map((entry) => entry.placeholder),
  )
  assert.equal(placeholders.length, PLACEHOLDERS.length, 'placeholder table should not have duplicates')
})

test('prompt tables in prompts/README.md and docs/AGENT-PROMPTS.md match prompt files', () => {
  const promptFiles = readdirSync(join(root, 'prompts'))
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .sort()
  for (const doc of ['prompts/README.md', 'docs/AGENT-PROMPTS.md']) {
    const { header, rows } = parseTable(read(doc), (cells) => cells[0] === 'Prompt')
    assert.ok(header, `${doc} should contain a Prompt table`)
    const names = []
    for (const row of rows) {
      const match = /\[`([^`]+\.md)`\]\(([^)]+)\)/.exec(row[0] ?? '')
      assert.ok(match, `${doc}: prompt row should link a .md file: ${row[0]}`)
      const target = resolve(root, dirname(doc), match[2])
      const relativeTarget = target.slice(root.length + 1)
      assert.equal(relativeTarget, `prompts/${match[1]}`, `${doc}: link target mismatch for ${match[1]}`)
      assert.ok(existsSync(target), `${doc}: missing prompt target ${match[1]}`)
      names.push(match[1])
    }
    assert.deepEqual([...names].sort(), promptFiles, `${doc} prompt table mismatch`)
  }
})

test('docs README index links resolve and cover every document', () => {
  const doc = 'docs/README.md'
  const text = read(doc)
  const targets = [[], []]
  const linked = new Set()
  for (const raw of extractLinkTargets(text)) {
    if (/^(https?:|mailto:|#)/.test(raw)) continue
    const cleaned = raw.split('#')[0]
    if (!cleaned) continue
    const target = resolve(root, dirname(doc), cleaned)
    assert.ok(existsSync(target), `${doc}: missing index target ${raw}`)
    linked.add(target)
    targets[0].push(raw)
  }
  const docs = readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .map((name) => resolve(root, 'docs', name))
  assert.ok(docs.length > 0)
  for (const file of docs) {
    assert.ok(linked.has(file), `docs README index does not link ${file.slice(root.length + 1)}`)
  }
  assert.ok(targets[0].length >= docs.length)
})

test('root README repository path table only links existing paths', () => {
  const { header, rows } = parseTable(read('README.md'), (cells) => cells[0] === 'Path')
  assert.ok(header, 'root README should contain a Path table')
  assert.ok(rows.length > 0)
  for (const row of rows) {
    for (const target of extractLinkTargets(row[0] ?? '')) {
      if (/^(https?:|mailto:|#)/.test(target)) continue
      const resolved = resolve(root, target.split('#')[0])
      assert.ok(existsSync(resolved), `root README path table links missing ${target}`)
      assert.ok(statSync(resolved).isFile() || statSync(resolved).isDirectory())
    }
  }
})
