import { describe, expect, test } from 'bun:test'
import { iconFingerprint, parseChannelIcon } from '../src/setup/icons'

describe('channel icons', () => {
  test('parses a Unicode emoji', () => {
    expect(parseChannelIcon('🎨')).toEqual({ id: null, name: '🎨' })
  })

  test('parses a custom emoji written as name:id', () => {
    const id = '1'.repeat(18)
    expect(parseChannelIcon(`hive:${id}`)).toEqual({ id, name: 'hive' })
  })

  test('rejects empty, spaced, and malformed values', () => {
    expect(parseChannelIcon(undefined)).toBeNull()
    expect(parseChannelIcon('   ')).toBeNull()
    expect(parseChannelIcon('two words')).toBeNull()
    expect(parseChannelIcon('hive:not-an-id')).toBeNull()
  })

  test('fingerprints distinguish Unicode from custom', () => {
    expect(iconFingerprint({ id: null, name: '🎨' })).toBe('unicode:🎨')
    expect(iconFingerprint({ id: '123', name: 'hive' })).toBe('123:hive')
  })
})
