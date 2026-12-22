import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSchemaFindings, loadSchema } from '../scripts/lib/schema-check.mjs'
import { PRESET_SCHEMA, validatePreset } from '../scripts/lib/validate.mjs'
import { REFERENCE_LIMITS, validateReferenceDataset } from '../scripts/lib/reference.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

function basePreset() {
  return JSON.parse(readFileSync(join(root, 'presets', 'oss-project', 'preset.json'), 'utf8'))
}

function exampleReference() {
  return JSON.parse(readFileSync(join(root, 'templates', 'reference.example.json'), 'utf8'))
}

function schemaKeywords(value, schema) {
  return checkSchemaFindings(value, schema).map((finding) => finding.keyword)
}

test('shipped presets and the example reference satisfy schema and validators together', () => {
  for (const name of ['oss-project', 'token-community', 'creator-community', 'gaming-community', 'small-team']) {
    const preset = JSON.parse(readFileSync(join(root, 'presets', name, 'preset.json'), 'utf8'))
    assert.deepEqual(checkSchemaFindings(preset, PRESET_SCHEMA), [], `${name} schema findings`)
    assert.deepEqual(validatePreset(preset).errors, [], `${name} validation errors`)
  }
  const referenceSchema = loadSchema(join(root, 'schema', 'reference.schema.json'))
  const reference = exampleReference()
  assert.deepEqual(checkSchemaFindings(reference, referenceSchema), [])
  assert.deepEqual(validateReferenceDataset(reference), [])
})

test('unknown preset fields are warnings normally and errors in strict mode', () => {
  const preset = basePreset()
  preset.unexpected = true
  assert.ok(schemaKeywords(preset, PRESET_SCHEMA).includes('additionalProperties'))
  const relaxed = validatePreset(preset)
  assert.deepEqual(relaxed.errors, [])
  assert.ok(relaxed.warnings.some((warning) => warning.includes('unknown field "unexpected"')))
  const strict = validatePreset(preset, { strict: true })
  assert.deepEqual(strict.warnings, [])
  assert.ok(strict.errors.some((error) => error.includes('unknown field "unexpected"')))
})

test('constrained preset fields are rejected by both schema and validator', () => {
  const cases = [
    ['schemaVersion const', (preset) => (preset.schemaVersion = 2), 'const'],
    ['id pattern', (preset) => (preset.id = 'Bad_ID'), 'pattern'],
    ['name minLength', (preset) => (preset.name = 'ab'), 'minLength'],
    ['name maxLength', (preset) => (preset.name = 'x'.repeat(81)), 'maxLength'],
    ['description minLength', (preset) => (preset.description = 'short'), 'minLength'],
    ['risk enum', (preset) => (preset.risk = 'extreme'), 'enum'],
    ['required copy', (preset) => delete preset.copy, 'required'],
    ['categories minItems', (preset) => (preset.categories = []), 'minItems'],
    ['channel type enum', (preset) => (preset.channels[0].type = 'stage'), 'enum'],
    ['channel access enum', (preset) => (preset.channels[0].access = 'secret'), 'enum'],
    ['channel name pattern', (preset) => (preset.channels[0].name = 'Bad Name'), 'pattern'],
    ['channel slowmode maximum', (preset) => (preset.channels[0].slowmodeSeconds = 999999), 'maximum'],
    ['channel unknown field', (preset) => (preset.channels[0].extra = true), 'additionalProperties'],
    ['role kind enum', (preset) => (preset.roles[0].kind = 'owner'), 'enum'],
    ['role color pattern', (preset) => (preset.roles[0].color = 'red'), 'pattern'],
    ['role permission enum', (preset) => (preset.roles[0].permissions = ['Administrator']), 'enum'],
    ['copy value pattern', (preset) => (preset.copy.welcome = '../escape.md'), 'pattern'],
    ['integrations unknown field', (preset) => (preset.integrations = { slack: {} }), 'additionalProperties'],
    ['automod rule trigger enum', (preset) => (preset.automod.rules[0].trigger = 'unknown'), 'enum'],
    ['automod actions minItems', (preset) => (preset.automod.rules[0].actions = []), 'minItems'],
  ]
  for (const [label, mutate, keyword] of cases) {
    const preset = basePreset()
    mutate(preset)
    const keywords = schemaKeywords(preset, PRESET_SCHEMA)
    assert.ok(keywords.includes(keyword), `${label}: expected schema ${keyword}, got ${keywords.join(', ')}`)
    const validation = validatePreset(preset, {
      strict: keyword === 'additionalProperties',
    })
    assert.ok(validation.errors.length > 0, `${label}: validator should reject`)
  }
})

test('uniqueItems constraints are enforced on contributor fields', () => {
  const preset = basePreset()
  preset.notes = ['same', 'same']
  assert.ok(schemaKeywords(preset, PRESET_SCHEMA).includes('uniqueItems'))
  assert.ok(validatePreset(preset).errors.length > 0)
})

test('reference schema and validator agree on bounds and constrained fields', () => {
  const schema = loadSchema(join(root, 'schema', 'reference.schema.json'))
  const cases = [
    ['name minLength', (ref) => (ref.name = ''), 'minLength'],
    ['name maxLength', (ref) => (ref.name = 'x'.repeat(REFERENCE_LIMITS.nameMax + 1)), 'maxLength'],
    ['entries minItems', (ref) => (ref.entries = []), 'minItems'],
    ['entry id pattern', (ref) => (ref.entries[0].id = 'Bad_ID'), 'pattern'],
    ['entry id max length', (ref) => (ref.entries[0].id = 'a'.repeat(65)), 'pattern'],
    ['entry title maxLength', (ref) => (ref.entries[0].title = 'x'.repeat(201)), 'maxLength'],
    ['entry category maxLength', (ref) => (ref.entries[0].category = 'x'.repeat(61)), 'maxLength'],
    ['entry url pattern', (ref) => (ref.entries[0].url = 'ftp://example.com/x'), 'pattern'],
    ['entry image format', (ref) => (ref.entries[0].image = 'not a url'), 'format'],
    [
      'facts maxItems',
      (ref) => (ref.entries[0].facts = Array.from({ length: 21 }, (_, i) => ({ label: `L${i}`, value: `V${i}` }))),
      'maxItems',
    ],
    ['fact unknown field', (ref) => (ref.entries[0].facts[0].source = 'wiki'), 'additionalProperties'],
    [
      'aliases maxItems',
      (ref) => (ref.entries[0].aliases = Array.from({ length: 11 }, (_, i) => `Alias ${i}`)),
      'maxItems',
    ],
    ['entry unknown field', (ref) => (ref.entries[0].extra = true), 'additionalProperties'],
    ['top-level unknown field', (ref) => (ref.extra = true), 'additionalProperties'],
    ['homeUrl pattern', (ref) => (ref.homeUrl = 'file:///tmp/wiki'), 'pattern'],
    ['schemaVersion const', (ref) => (ref.schemaVersion = 2), 'const'],
  ]
  for (const [label, mutate, keyword] of cases) {
    const reference = exampleReference()
    mutate(reference)
    const keywords = schemaKeywords(reference, schema)
    assert.ok(
      keywords.includes(keyword),
      `${label}: expected schema ${keyword}, got ${keywords.join(', ') || '(none)'}`,
    )
    assert.ok(validateReferenceDataset(reference).length > 0, `${label}: reference validator should reject`)
  }
})

test('reference boundary values accepted by schema are also accepted by the validator', () => {
  const schema = loadSchema(join(root, 'schema', 'reference.schema.json'))
  const reference = exampleReference()
  const entry = reference.entries[0]
  entry.id = 'a'.repeat(64)
  entry.facts = Array.from({ length: REFERENCE_LIMITS.factsMax }, (_, i) => ({
    label: `Label ${i}`,
    value: `Value ${i}`,
  }))
  entry.aliases = Array.from({ length: REFERENCE_LIMITS.aliasesMax }, (_, i) => `Alias ${i}`)
  assert.deepEqual(checkSchemaFindings(reference, schema), [])
  assert.deepEqual(validateReferenceDataset(reference), [])
  reference.entries.push({ ...entry, id: 'b'.repeat(64) })
  assert.deepEqual(checkSchemaFindings(reference, schema), [])
  assert.deepEqual(validateReferenceDataset(reference), [])
  reference.entries.push({ ...entry, id: 'b'.repeat(64) })
  assert.deepEqual(checkSchemaFindings(reference, schema), [])
  const duplicates = validateReferenceDataset(reference)
  assert.deepEqual(duplicates, ['reference has a duplicate id "' + 'b'.repeat(64) + '"'])
})
