import { describe, expect, test } from 'bun:test'
import { ChannelType, PermissionFlagsBits } from 'discord.js'
import {
  channelOverwrites,
  colorToInt,
  compatibleType,
  desiredRolePositions,
  permissionBits,
  staffOverwrites,
  stripMemberBits,
} from '../src/permissions'

describe('permissions', () => {
  test('converts hex colors', () => {
    expect(colorToInt('#2f81f7')).toBe(0x2f81f7)
    expect(() => colorToInt('blue')).toThrow()
  })

  test('combines permission bits', () => {
    const bits = permissionBits(['ViewChannel', 'SendMessages'])
    expect(bits & PermissionFlagsBits.ViewChannel).toBeTruthy()
    expect(bits & PermissionFlagsBits.SendMessages).toBeTruthy()
    expect(() => permissionBits(['NotAPermission'])).toThrow()
  })

  test('read-only denies sending', () => {
    const overwrites = channelOverwrites({
      everyoneId: 'everyone',
      botId: 'bot',
      access: 'read-only',
      type: 'text',
      staffRoleIds: ['staff'],
    })
    const everyone = overwrites.find((item) => item.id === 'everyone') as { deny?: bigint[] }
    expect(everyone.deny).toContain(PermissionFlagsBits.SendMessages)
    expect(everyone.deny).toContain(PermissionFlagsBits.MentionEveryone)
  })

  test('open allows sending but not mentions', () => {
    const overwrites = channelOverwrites({
      everyoneId: 'everyone',
      botId: 'bot',
      access: 'open',
      type: 'text',
      staffRoleIds: ['staff'],
    })
    const everyone = overwrites.find((item) => item.id === 'everyone') as { allow?: bigint[]; deny?: bigint[] }
    expect(everyone.allow).toContain(PermissionFlagsBits.SendMessages)
    expect(everyone.deny).toContain(PermissionFlagsBits.MentionEveryone)
  })

  test('staff channel hides from everyone', () => {
    const overwrites = staffOverwrites({ everyoneId: 'everyone', botId: 'bot', staffRoleIds: ['staff'] })
    const everyone = overwrites.find((item) => item.id === 'everyone') as { deny?: bigint[] }
    expect(everyone.deny).toContain(PermissionFlagsBits.ViewChannel)
  })

  test('can omit the mention deny when the bot cannot set it', () => {
    const overwrites = channelOverwrites({
      everyoneId: 'everyone',
      botId: 'bot',
      access: 'read-only',
      type: 'text',
      staffRoleIds: ['staff'],
      canMentionEveryone: false,
    })
    const everyone = overwrites.find((item) => item.id === 'everyone') as { deny?: bigint[] }
    expect(everyone.deny).not.toContain(PermissionFlagsBits.MentionEveryone)
    expect(everyone.deny).toContain(PermissionFlagsBits.SendMessages)
  })

  test('member channel grants the gate role', () => {
    const overwrites = channelOverwrites({
      everyoneId: 'everyone',
      botId: 'bot',
      access: 'member',
      type: 'text',
      staffRoleIds: ['staff'],
      memberRoleId: 'member',
    })
    const everyone = overwrites.find((item) => item.id === 'everyone') as { deny?: bigint[] }
    const member = overwrites.find((item) => item.id === 'member') as { allow?: bigint[] }
    expect(everyone.deny).toContain(PermissionFlagsBits.ViewChannel)
    expect(everyone.deny).toContain(PermissionFlagsBits.MentionEveryone)
    expect(member.allow).toContain(PermissionFlagsBits.SendMessages)
  })

  test('voice access uses connect rather than send', () => {
    const overwrites = channelOverwrites({
      everyoneId: 'everyone',
      botId: 'bot',
      access: 'open',
      type: 'voice',
      staffRoleIds: [],
    })
    const everyone = overwrites.find((item) => item.id === 'everyone') as { allow?: bigint[] }
    expect(everyone.allow).toContain(PermissionFlagsBits.Connect)
    expect(everyone.allow).not.toContain(PermissionFlagsBits.SendMessages)
  })

  test('text is a compatible fallback for forums and announcements', () => {
    expect(compatibleType(ChannelType.GuildText, 'forum')).toBe(true)
    expect(compatibleType(ChannelType.GuildText, 'announcement')).toBe(true)
    expect(compatibleType(ChannelType.GuildVoice, 'text')).toBe(false)
    expect(compatibleType(ChannelType.GuildText, 'voice')).toBe(false)
  })
})

describe('member permissions and role order', () => {
  test('strips member pin and slowmode bypass but keeps the rest', () => {
    const start =
      PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.SendMessages |
      PermissionFlagsBits.PinMessages |
      PermissionFlagsBits.BypassSlowmode
    const result = stripMemberBits(start)
    expect(result & PermissionFlagsBits.PinMessages).toBe(0n)
    expect(result & PermissionFlagsBits.BypassSlowmode).toBe(0n)
    expect(result & PermissionFlagsBits.ViewChannel).toBeTruthy()
    expect(result & PermissionFlagsBits.SendMessages).toBeTruthy()
  })

  test('leaves a clean bitfield untouched', () => {
    const start = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages
    expect(stripMemberBits(start)).toBe(start)
  })

  test('keeps unmanaged roles above the bot and orders managed roles below it', () => {
    const positions = desiredRolePositions({
      presetRoleIds: ['maintainer', 'releases', 'author'],
      otherRoleIds: ['booster'],
      botId: 'bot',
    })
    expect(positions).toEqual([
      { id: 'booster', position: 5 },
      { id: 'bot', position: 4 },
      { id: 'maintainer', position: 3 },
      { id: 'releases', position: 2 },
      { id: 'author', position: 1 },
    ])
  })

  test('never assigns position 0, which belongs to @everyone', () => {
    const positions = desiredRolePositions({ presetRoleIds: ['one'], otherRoleIds: [], botId: 'bot' })
    expect(Math.min(...positions.map((entry) => entry.position))).toBeGreaterThan(0)
  })
})
