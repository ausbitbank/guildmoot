import { describe, expect, test } from 'bun:test'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PresetError, loadPreset } from '../src/preset'

const root = resolve(import.meta.dir, '..', '..')
const presetsDir = join(root, 'presets')

const presets = readdirSync(presetsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()

describe('presets', () => {
  for (const name of presets) {
    test(`${name} loads with copy and cross-references`, () => {
      const loaded = loadPreset(join(presetsDir, name, 'preset.json'))
      expect(loaded.preset.id).toBe(name)
      expect(loaded.copy.get('welcome')?.length).toBeGreaterThan(0)
      expect(loaded.copy.get('rules')?.length).toBeGreaterThan(0)
      expect(loaded.channels.size).toBe(loaded.preset.channels.length)
      expect(loaded.roles.size).toBe(loaded.preset.roles.length)
      expect(loaded.categories.size).toBe(loaded.preset.categories.length)
    })
  }

  test('public presets declare a honeypot channel', () => {
    for (const name of ['oss-project', 'creator-community', 'gaming-community', 'token-community']) {
      const loaded = loadPreset(join(presetsDir, name, 'preset.json'))
      expect(loaded.preset.automod.honeypotChannel).toBeTruthy()
      expect(loaded.channels.has(loaded.preset.automod.honeypotChannel!)).toBe(true)
    }
  })
})

describe('reference datasets', () => {
  function withReference(reference: unknown, relative = 'reference.json') {
    const dir = mkdtempSync(join(tmpdir(), 'guildmoot-preset-'))
    cpSync(join(presetsDir, 'small-team'), dir, { recursive: true })
    const presetPath = join(dir, 'preset.json')
    const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
    preset.reference = relative
    writeFileSync(presetPath, JSON.stringify(preset, null, 2))
    writeFileSync(join(dir, 'reference.json'), JSON.stringify(reference, null, 2))
    try {
      return loadPreset(presetPath)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  test('loads entries and exposes them for /lookup', () => {
    const loaded = withReference({
      name: 'Example reference',
      homeUrl: 'https://example.test/',
      entries: [{ id: 'bakery', title: 'Bakery', category: 'Building', facts: [{ label: 'Cost', value: '150' }] }],
    })
    expect(loaded.reference?.name).toBe('Example reference')
    expect(loaded.reference?.entries).toHaveLength(1)
    expect(loaded.reference?.entries[0]?.facts?.[0]?.value).toBe('150')
  })

  test('presets without a reference dataset stay valid', () => {
    const loaded = loadPreset(join(presetsDir, 'small-team', 'preset.json'))
    expect(loaded.reference).toBeUndefined()
  })

  function expectPresetError(address: () => unknown, fragment: string) {
    try {
      address()
    } catch (error) {
      expect(error).toBeInstanceOf(PresetError)
      expect((error as PresetError).problems.join('\n')).toContain(fragment)
      return
    }
    throw new Error('expected a PresetError')
  }

  test('rejects duplicate ids', () => {
    expectPresetError(
      () =>
        withReference({
          name: 'Example',
          entries: [
            { id: 'mill', title: 'Mill', category: 'Building' },
            { id: 'mill', title: 'Mill again', category: 'Building' },
          ],
        }),
      'duplicate id "mill"',
    )
  })

  test('rejects an entry without a title or category', () => {
    expectPresetError(
      () => withReference({ name: 'Example', entries: [{ id: 'mill', title: '', category: '' }] }),
      'is missing a title',
    )
  })

  test('rejects a non-http url and image', () => {
    expectPresetError(
      () =>
        withReference({
          name: 'Example',
          entries: [{ id: 'mill', title: 'Mill', category: 'Building', url: 'javascript:alert(1)' }],
        }),
      'url must be an absolute http(s) URL',
    )
  })

  test('rejects an empty entry list', () => {
    expectPresetError(() => withReference({ name: 'Example', entries: [] }), 'must be a non-empty array')
  })

  test('rejects a missing reference file', () => {
    expectPresetError(() => withReference({ name: 'Example', entries: [] }, 'missing.json'), 'is missing')
  })

  test('rejects a reference path that escapes the preset folder', () => {
    expectPresetError(
      () => withReference({ name: 'Example', entries: [{ id: 'a', title: 'A', category: 'B' }] }, '../reference.json'),
      'reference',
    )
  })

  test('rejects a security-vocabulary AutoMod rule with block or timeout action', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guildmoot-preset-'))
    cpSync(join(presetsDir, 'oss-project'), dir, { recursive: true })
    const presetPath = join(dir, 'preset.json')
    const value = JSON.parse(readFileSync(presetPath, 'utf8')) as {
      automod: { rules: { key: string; actions: string[] }[] }
    }
    const rule = value.automod.rules.find((item) => item.key === 'security-vocabulary')
    expect(rule).toBeDefined()
    rule!.actions = ['block', 'alert']
    writeFileSync(presetPath, JSON.stringify(value, null, 2))
    try {
      expectPresetError(() => loadPreset(presetPath), 'alert-only')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
