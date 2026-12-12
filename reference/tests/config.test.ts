import { describe, expect, test } from 'bun:test'
import { loadConfig } from '../src/config'

const guild = '1'.repeat(18)
const base = {
  DISCORD_TOKEN: 'token-value',
  DISCORD_GUILD_ID: guild,
  PRESET_PATH: '../presets/oss-project/preset.json',
}

describe('config', () => {
  test('loads required values and defaults', () => {
    const config = loadConfig(base)
    expect(config.guildId).toBe(guild)
    expect(config.httpHost).toBe('127.0.0.1')
    expect(config.httpPort).toBe(8790)
    expect(config.moderationEnabled).toBe(true)
  })

  test('parses preserve-layout mode', () => {
    expect(loadConfig(base).preserveLayout).toBe(false)
    expect(loadConfig({ ...base, SETUP_PRESERVE_LAYOUT: 'true' }).preserveLayout).toBe(true)
  })

  test('parses channel and role overrides', () => {
    const config = loadConfig({
      ...base,
      CHANNEL_MODLOG: '2'.repeat(18),
      ROLE_MODERATOR: '3'.repeat(18),
    })
    expect(config.channelOverrides.modlog).toBe('2'.repeat(18))
    expect(config.roleOverrides.moderator).toBe('3'.repeat(18))
  })

  test('rejects missing secrets', () => {
    expect(() => loadConfig({ DISCORD_GUILD_ID: guild })).toThrow()
  })

  test('rejects malformed ids and booleans', () => {
    expect(() => loadConfig({ ...base, DISCORD_GUILD_ID: '123' })).toThrow()
    expect(() => loadConfig({ ...base, HTTP_ENABLED: 'sometimes' })).toThrow()
  })

  test('requires a reasonably long announce token when used', () => {
    expect(() => loadConfig({ ...base, ANNOUNCE_TOKEN: 'short' })).toThrow()
  })

  test('validates the optional source URL', () => {
    expect(loadConfig({ ...base, SOURCE_URL: 'https://example.test/source' }).sourceUrl).toBe(
      'https://example.test/source',
    )
    expect(() => loadConfig({ ...base, SOURCE_URL: 'not-a-url' })).toThrow()
  })
})

test('parses the project-owner allow-list', () => {
  const config = loadConfig({ ...base, OWNER_DISCORD_IDS: `${'2'.repeat(18)}, ${'3'.repeat(18)}` })
  expect(config.ownerIds).toEqual(['2'.repeat(18), '3'.repeat(18)])
  expect(() => loadConfig({ ...base, OWNER_DISCORD_IDS: 'not-an-id' })).toThrow()
})
