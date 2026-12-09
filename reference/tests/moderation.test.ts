import { describe, expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import { lockdownChannelKeys } from '../src/moderation'
import { loadPreset } from '../src/preset'
import { parseDuration } from '../src/util/text'

const root = resolve(import.meta.dir, '..', '..')
const loaded = loadPreset(join(root, 'presets', 'oss-project', 'preset.json'))

describe('lockdown scopes', () => {
  test('community selects open community channels', () => {
    const keys = lockdownChannelKeys(loaded, 'community')
    expect(keys).toContain('general')
    expect(keys).not.toContain('help')
    expect(keys).not.toContain('announcements')
    expect(keys).not.toContain('modlog')
  })

  test('support selects the support category', () => {
    const keys = lockdownChannelKeys(loaded, 'support')
    expect(keys).toContain('help')
    expect(keys).toContain('suggestions')
    expect(keys).not.toContain('general')
  })

  test('all selects every open channel and never staff channels', () => {
    const keys = lockdownChannelKeys(loaded, 'all')
    expect(keys).toContain('general')
    expect(keys).toContain('help')
    expect(keys).not.toContain('modlog')
    expect(keys.length).toBeGreaterThan(5)
  })
})

describe('durations', () => {
  test('parses minutes, hours, and days', () => {
    expect(parseDuration('10m')).toBe(600_000)
    expect(parseDuration('1h')).toBe(3_600_000)
    expect(parseDuration('7d')).toBe(604_800_000)
  })

  test('rejects nonsense and out-of-range values', () => {
    expect(() => parseDuration('soon')).toThrow()
    expect(() => parseDuration('0m')).toThrow()
    expect(() => parseDuration('29d')).toThrow()
  })
})
