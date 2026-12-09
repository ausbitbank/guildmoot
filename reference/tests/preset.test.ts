import { describe, expect, test } from 'bun:test'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadPreset } from '../src/preset'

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
