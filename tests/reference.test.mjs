import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  REFERENCE_LIMITS,
  buildReferenceDataset,
  collectReferenceUrls,
  isHttpUrl,
  loadReferenceDataset,
  loadReferenceInputs,
  readReferenceInput,
  resolveContainedPath,
  serializeReferenceDataset,
  slugifyId,
  validateReferenceDataset,
} from '../scripts/lib/reference.mjs'
import { parseArgs, run } from '../scripts/build-reference.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'guildmoot-ref-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function exampleReference() {
  return JSON.parse(readFileSync(join(root, 'templates', 'reference.example.json'), 'utf8'))
}

function capture() {
  const streams = { out: '', err: '' }
  return {
    streams,
    io: {
      stdout: { write: (chunk) => (streams.out += chunk) },
      stderr: { write: (chunk) => (streams.err += chunk) },
    },
  }
}

test('validates the example reference dataset and mirrors source limits', () => {
  const reference = exampleReference()
  assert.deepEqual(validateReferenceDataset(reference), [])
  assert.equal(validateReferenceDataset(null)[0], 'reference must be an object')
  assert.ok(
    validateReferenceDataset({ name: 'x', entries: [{ id: 'a', title: 'A', category: 'C', extra: 1 }] }).some((p) =>
      p.includes('unknown field "extra"'),
    ),
  )
  assert.ok(
    validateReferenceDataset({
      name: 'x',
      entries: [
        { id: 'a', title: 'A', category: 'C' },
        { id: 'a', title: 'B', category: 'C' },
      ],
    }).includes('reference has a duplicate id "a"'),
  )
  assert.ok(
    validateReferenceDataset({
      name: 'x',
      entries: [{ id: 'a', title: 'A', category: 'C', url: 'ftp://example.com' }],
    }).some((p) => p.includes('url must be an absolute http(s) URL')),
  )
  assert.ok(
    validateReferenceDataset({ name: 'x', entries: [{ id: 'Bad_ID', title: 'A', category: 'C' }] }).some((p) =>
      p.includes('lowercase kebab-case'),
    ),
  )
  assert.ok(validateReferenceDataset({ name: 'x', entries: [] })[0].includes('non-empty array'))
  const tooManyAliases = exampleReference()
  tooManyAliases.entries[0].aliases = Array.from({ length: REFERENCE_LIMITS.aliasesMax + 1 }, (_, i) => `a${i}`)
  assert.ok(validateReferenceDataset(tooManyAliases).some((p) => p.includes('aliases must have at most')))
  const tooManyFacts = exampleReference()
  tooManyFacts.entries[0].facts = Array.from({ length: REFERENCE_LIMITS.factsMax + 1 }, (_, i) => ({
    label: `l${i}`,
    value: `v${i}`,
  }))
  assert.ok(validateReferenceDataset(tooManyFacts).some((p) => p.includes('facts must have at most')))
})

test('validates URLs, containment, and preset reference files', (t) => {
  const dir = tempDir(t)
  assert.equal(isHttpUrl('https://example.com/a'), true)
  assert.equal(isHttpUrl('http://example.com'), true)
  assert.equal(isHttpUrl('ftp://example.com'), false)
  assert.equal(isHttpUrl('/relative/path'), false)
  assert.equal(isHttpUrl('javascript:alert(1)'), false)
  assert.equal(isHttpUrl(42), false)

  assert.equal(resolveContainedPath(dir, 'reference.json'), join(dir, 'reference.json'))
  assert.equal(resolveContainedPath(dir, '../escape.json'), null)
  assert.equal(resolveContainedPath(dir, '/etc/passwd'), null)
  assert.equal(resolveContainedPath(dir, '.'), dir)

  writeFileSync(join(dir, 'reference.json'), JSON.stringify(exampleReference()))
  assert.deepEqual(loadReferenceDataset(dir, 'reference.json').problems, [])
  assert.ok(loadReferenceDataset(dir, '../escape.json').problems[0].includes('escapes the preset folder'))
  assert.ok(loadReferenceDataset(dir, 'missing.json').problems[0].includes('missing'))
  writeFileSync(join(dir, 'bad.json'), '{nope')
  assert.ok(loadReferenceDataset(dir, 'bad.json').problems[0].includes('not valid JSON'))
  writeFileSync(join(dir, 'invalid.json'), JSON.stringify({ name: '', entries: [] }))
  assert.ok(loadReferenceDataset(dir, 'invalid.json').problems.length >= 2)
})

test('reads JSON, JSON array, JSONL, CSV, and text reference inputs', () => {
  const dataset = readReferenceInput('ref.json', JSON.stringify(exampleReference()))
  assert.equal(dataset.entries.length, 3)
  assert.equal(dataset.meta.name, 'Example reference')
  assert.equal(dataset.meta.homeUrl, 'https://example.com/wiki/')

  const array = readReferenceInput('items.json', JSON.stringify([{ title: 'One' }, { title: 'Two' }]))
  assert.deepEqual(
    array.entries.map((entry) => entry.title),
    ['One', 'Two'],
  )
  const single = readReferenceInput('one.json', JSON.stringify({ id: 'one', title: 'One', category: 'X' }))
  assert.equal(single.entries.length, 1)
  assert.throws(() => readReferenceInput('bad.json', '{'), /invalid JSON/)

  const jsonl = readReferenceInput(
    'entries.jsonl',
    '{"id":"a","title":"Alpha","category":"C"}\n\n{"meta":true,"name":"ignored"}\n{"id":"b","title":"Beta","category":"C"}\n',
  )
  assert.deepEqual(
    jsonl.entries.map((entry) => entry.id),
    ['a', 'b'],
  )
  assert.throws(() => readReferenceInput('bad.jsonl', '{"id":'), /bad\.jsonl:1: invalid JSONL/)

  const csv = readReferenceInput(
    'entries.csv',
    'id,title,category,url,aliases,fact_0_label,fact_0_value,fact_1_label,fact_1_value\n' +
      'b,"Bakery, main",Building,https://example.com/bakery,"bakeries|bakes",Cost,"150 ""coins""",Workers,6\n' +
      ',Bread,Good,https://example.com/bread,loaves,,,,\n',
  )
  assert.equal(csv.entries.length, 2)
  assert.equal(csv.entries[0].title, 'Bakery, main')
  assert.deepEqual(csv.entries[0].aliases, ['bakeries', 'bakes'])
  assert.deepEqual(csv.entries[0].facts, [
    { label: 'Cost', value: '150 "coins"' },
    { label: 'Workers', value: '6' },
  ])
  assert.equal(csv.entries[1].id, undefined)
  assert.equal(csv.entries[1].aliases[0], 'loaves')

  const csvJsonFacts = readReferenceInput(
    'facts.csv',
    'title,category,facts\nBread,Good,"[{""label"":""Price"",""value"":""8""}]"\n',
  )
  assert.deepEqual(csvJsonFacts.entries[0].facts, [{ label: 'Price', value: '8' }])

  const txt = readReferenceInput('links.txt', 'Bakery | https://example.com/bakery\nBread\n')
  assert.deepEqual(txt.entries, [{ title: 'Bakery', url: 'https://example.com/bakery' }, { title: 'Bread' }])
  assert.throws(() => readReferenceInput('table.xml', '<x/>'), /unsupported input extension/)
})

test('builds stable ids, deduplicates generated ids, and sorts output', () => {
  const entries = [
    { title: 'Bread', category: 'Good', aliases: ['loaves', 'loaf', 'loaves'] },
    { title: 'Bread', category: 'Good' },
    { title: 'Bread', category: 'Other' },
    { title: 'Café Guide!', category: 'Docs', url: 'https://example.com/guide' },
    { id: 'custom-id', title: 'Custom', category: 'Docs' },
    { title: 'Ignored without category?' },
  ]
  const first = buildReferenceDataset(entries, { name: 'Wiki', homeUrl: 'https://example.com/wiki' })
  const second = buildReferenceDataset([...entries].reverse(), { name: 'Wiki', homeUrl: 'https://example.com/wiki' })
  assert.deepEqual(first, second, 'input order must not change output')
  assert.equal(first.schemaVersion, 1)
  assert.equal(first.name, 'Wiki')
  assert.equal(first.homeUrl, 'https://example.com/wiki')
  assert.deepEqual(
    first.entries.map((entry) => entry.id),
    [...first.entries.map((entry) => entry.id)].sort(),
  )
  const ids = first.entries.map((entry) => entry.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(ids.includes('custom-id'))
  assert.ok(ids.includes('cafe-guide'))
  assert.ok(ids.includes('bread'))
  const defaulted = first.entries.find((entry) => entry.title === 'Ignored without category?')
  assert.equal(defaulted.category, 'General')
  assert.deepEqual(first.entries.find((entry) => entry.id === 'bread').aliases, ['loaf', 'loaves'])
  assert.deepEqual(validateReferenceDataset(first), [])

  const withDuplicateExplicit = buildReferenceDataset([
    { id: 'dup', title: 'One', category: 'C' },
    { id: 'dup', title: 'Two', category: 'C' },
  ])
  assert.ok(validateReferenceDataset(withDuplicateExplicit).some((p) => p.includes('duplicate id "dup"')))
  assert.equal(slugifyId('  Café & Crème  '), 'cafe-creme')
  assert.equal(slugifyId('!!!'), 'entry')
  assert.equal(slugifyId('abcdef', 3), 'abc')
})

test('collects unique sorted URLs from reference datasets', () => {
  const reference = exampleReference()
  reference.entries[1].image = reference.entries[0].image
  const urls = collectReferenceUrls(reference)
  assert.equal(new Set(urls).size, urls.length)
  assert.deepEqual(urls, [...urls].sort())
  assert.ok(urls.includes('https://example.com/wiki/'))
  assert.ok(urls.includes('https://example.com/wiki/bakery.png'))
})

test('loadReferenceInputs merges inputs and reads metadata from the first dataset', (t) => {
  const dir = tempDir(t)
  const first = join(dir, 'first.json')
  const second = join(dir, 'second.jsonl')
  writeFileSync(first, JSON.stringify(exampleReference()))
  writeFileSync(second, '{"id":"extra","title":"Extra","category":"C"}\n')
  const loaded = loadReferenceInputs([first, second])
  assert.equal(loaded.entries.length, 4)
  assert.equal(loaded.meta.name, 'Example reference')
  assert.throws(() => loadReferenceInputs([join(dir, 'missing.json')]), /Input file not found/)
})

test('builder CLI writes deterministic output and supports --check and --urls', (t) => {
  const dir = tempDir(t)
  const input = join(dir, 'items.csv')
  const out = join(dir, 'nested', 'reference.json')
  const urlsOut = join(dir, 'urls.json')
  writeFileSync(
    input,
    'title,category,url\nBakery,Building,https://example.com/bakery\nBread,Good,https://example.com/bread\n',
  )

  const args = parseArgs([
    input,
    '--out',
    out,
    '--name',
    'Town wiki',
    '--home-url=https://example.com/wiki',
    '--urls=' + urlsOut,
  ])
  assert.equal(args.out, out)
  assert.equal(args.urls, true)
  assert.equal(args.urlsPath, urlsOut)
  assert.throws(() => parseArgs(['--out']), /--out requires a path/)
  assert.throws(() => parseArgs(['--bogus']), /Unknown option/)

  const first = capture()
  assert.equal(
    run(
      [input, '--out', out, '--name', 'Town wiki', '--home-url=https://example.com/wiki', '--urls=' + urlsOut],
      first.io,
    ),
    0,
  )
  const written = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(written.name, 'Town wiki')
  assert.equal(written.homeUrl, 'https://example.com/wiki')
  assert.deepEqual(
    written.entries.map((entry) => entry.id),
    ['bakery', 'bread'],
  )
  assert.deepEqual(JSON.parse(readFileSync(urlsOut, 'utf8')), [
    'https://example.com/bakery',
    'https://example.com/bread',
    'https://example.com/wiki',
  ])

  const check = capture()
  assert.equal(
    run(
      [
        input,
        '--out',
        out,
        '--name',
        'Town wiki',
        '--home-url=https://example.com/wiki',
        '--check',
        '--urls=' + urlsOut,
      ],
      check.io,
    ),
    0,
  )
  assert.equal(check.streams.err, '')

  writeFileSync(out, '{"stale":true}\n')
  const stale = capture()
  assert.equal(
    run(
      [
        input,
        '--out',
        out,
        '--name',
        'Town wiki',
        '--home-url=https://example.com/wiki',
        '--check',
        '--urls=' + urlsOut,
      ],
      stale.io,
    ),
    1,
  )
  assert.match(stale.streams.err, /out of date/)

  assert.equal(
    run([input, '--out', out, '--name', 'Town wiki', '--home-url=https://example.com/wiki'], capture().io),
    0,
  )
  writeFileSync(urlsOut, '[]\n')
  const staleUrls = capture()
  assert.equal(
    run(
      [
        input,
        '--out',
        out,
        '--name',
        'Town wiki',
        '--home-url=https://example.com/wiki',
        '--check',
        '--urls=' + urlsOut,
      ],
      staleUrls.io,
    ),
    1,
  )
  assert.match(staleUrls.streams.err, /urls\.json is missing or out of date/)

  const stdout = capture()
  assert.equal(run([input, '--category', 'Food'], stdout.io), 0)
  const parsed = JSON.parse(stdout.streams.out)
  assert.equal(parsed.name, 'Reference')
  assert.equal(parsed.entries[0].category, 'Building')

  const urlsOnly = capture()
  assert.equal(run([input, '--urls'], urlsOnly.io), 0)
  assert.deepEqual(urlsOnly.streams.out.trim().split('\n'), ['https://example.com/bakery', 'https://example.com/bread'])

  const noInputs = capture()
  assert.equal(run([], noInputs.io), 2)
  assert.match(noInputs.streams.err, /at least one input file is required/)

  const help = capture()
  assert.equal(run(['--help'], help.io), 0)
  assert.match(help.streams.out, /--check/)

  assert.throws(() => run([input, '--check'], capture().io), /--check requires --out/)
})

test('serializeReferenceDataset ends with a newline and is stable', () => {
  const reference = exampleReference()
  const serialized = serializeReferenceDataset(reference)
  assert.ok(serialized.endsWith('\n'))
  assert.deepEqual(JSON.parse(serialized), reference)
  assert.equal(serializeReferenceDataset(JSON.parse(serialized)), serialized)
})
