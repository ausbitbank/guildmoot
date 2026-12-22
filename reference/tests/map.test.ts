import { describe, expect, test } from 'bun:test'
import { ChannelType } from 'discord.js'
import { formatMapResult, mapGuild } from '../src/cli/map'
import type { Preset } from '../src/types'

const sid = (digit: string) => digit.repeat(18)

const preset: Pick<Preset, 'categories' | 'roles' | 'channels'> = {
  categories: [{ key: 'general', name: 'General', purpose: 'General discussion' }],
  roles: [{ key: 'member', name: 'Member', kind: 'member', color: '#112233' }],
  channels: [{ key: 'welcome', name: 'welcome', type: 'text', category: 'general', access: 'open' }],
}

describe('guild adoption mapper', () => {
  test('matches categories, channels, and roles by name and emits paste-ready env lines', () => {
    const result = mapGuild({
      preset,
      channels: [
        { id: sid('1'), name: 'General', type: ChannelType.GuildCategory },
        { id: sid('2'), name: 'welcome', type: ChannelType.GuildText },
      ],
      roles: [{ id: sid('3'), name: 'Member' }],
    })
    expect(result.warnings).toEqual([])
    expect(result.lines).toEqual([
      `CHANNEL_GENERAL=${sid('1')}`,
      `CHANNEL_WELCOME=${sid('2')}`,
      `ROLE_MEMBER=${sid('3')}`,
    ])
    expect(formatMapResult(result)).toEqual(result.lines)
  })

  test('prefers override, then stored managed id, then name', () => {
    const channels = [
      { id: 'cat-1', name: 'General', type: ChannelType.GuildCategory },
      { id: 'ch-old', name: 'old-welcome', type: ChannelType.GuildText },
      { id: 'ch-override', name: 'welcome', type: ChannelType.GuildText },
    ]
    const overridden = mapGuild({
      preset,
      channels,
      roles: [],
      overrides: { channel: { welcome: 'ch-override' }, role: {} },
      stored: { categories: { general: 'cat-1' }, channels: { welcome: 'ch-old' }, roles: {} },
    })
    expect(overridden.lines).toContain('CHANNEL_WELCOME=ch-override')
    expect(overridden.lines).toContain('CHANNEL_GENERAL=cat-1')

    const stored = mapGuild({
      preset,
      channels,
      roles: [{ id: 'role-stored', name: 'Renamed member' }],
      overrides: {},
      stored: { categories: { general: 'cat-1' }, channels: { welcome: 'ch-old' }, roles: { member: 'role-stored' } },
    })
    expect(stored.lines).toContain('CHANNEL_WELCOME=ch-old')
    expect(stored.lines).toContain('ROLE_MEMBER=role-stored')
    expect(stored.warnings.some((warning) => warning.includes('medium confidence'))).toBe(true)
  })

  test('warns about missing and ambiguous matches with remediation', () => {
    const result = mapGuild({
      preset: {
        ...preset,
        channels: [
          ...preset.channels,
          { key: 'help', name: 'help', type: 'text', category: 'general', access: 'open' },
        ],
      },
      channels: [
        { id: 'cat-1', name: 'General', type: ChannelType.GuildCategory },
        { id: 'help-1', name: 'help', type: ChannelType.GuildText },
        { id: 'help-2', name: 'help', type: ChannelType.GuildText },
      ],
      roles: [],
    })
    expect(result.lines).toContain('CHANNEL_GENERAL=cat-1')
    expect(result.warnings.some((warning) => warning.includes('multiple live channels match "help"'))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('set CHANNEL_HELP'))).toBe(true)
    expect(result.warnings.some((warning) => warning.includes('no live channel matches "welcome"'))).toBe(true)
    expect(formatMapResult(result).every((line) => line.startsWith('# warning: ') || /^[A-Z_]+=/.test(line))).toBe(true)
  })
})
