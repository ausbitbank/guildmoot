import { ChannelType, PermissionFlagsBits, type OverwriteResolvable } from 'discord.js'
import type { Access, ChannelTypeName } from './types'

export function colorToInt(hex: string): number {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new Error(`Invalid color "${hex}"`)
  return Number.parseInt(hex.slice(1), 16)
}

export function permissionBits(names: readonly string[]): bigint {
  let bits = 0n
  const table = PermissionFlagsBits as unknown as Record<string, bigint>
  for (const name of names) {
    const bit = table[name]
    if (bit === undefined) throw new Error(`Unknown Discord permission "${name}"`)
    bits |= bit
  }
  return bits
}

const TEXT_READ = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AddReactions,
]

const TEXT_SEND = [
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
]

const VOICE_USE = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.Connect,
  PermissionFlagsBits.Speak,
  PermissionFlagsBits.Stream,
  PermissionFlagsBits.UseVAD,
]

const BOT_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.SendMessagesInThreads,
  PermissionFlagsBits.CreatePublicThreads,
  PermissionFlagsBits.ManageThreads,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.ManageMessages,
]

function botOverwrite(botId: string, voice: boolean): OverwriteResolvable {
  return {
    id: botId,
    allow: voice ? [...VOICE_USE] : [...BOT_PERMISSIONS],
  }
}

export function staffOverwrites(input: {
  everyoneId: string
  botId: string
  staffRoleIds: readonly string[]
}): OverwriteResolvable[] {
  const overwrites: OverwriteResolvable[] = [
    { id: input.everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
  ]
  for (const roleId of input.staffRoleIds) {
    overwrites.push({
      id: roleId,
      allow: [...TEXT_READ, ...TEXT_SEND],
    })
  }
  overwrites.push(botOverwrite(input.botId, false))
  return overwrites
}

export function channelOverwrites(input: {
  everyoneId: string
  botId: string
  access: Access
  type: ChannelTypeName
  staffRoleIds: readonly string[]
  memberRoleId?: string
  canMentionEveryone?: boolean
}): OverwriteResolvable[] {
  const voice = input.type === 'voice'
  if (input.access === 'staff') return staffOverwrites(input)

  if (voice) {
    if (input.access === 'member') {
      const overwrites: OverwriteResolvable[] = [
        { id: input.everyoneId, deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
      ]
      if (input.memberRoleId) overwrites.push({ id: input.memberRoleId, allow: VOICE_USE })
      overwrites.push(botOverwrite(input.botId, true))
      return overwrites
    }
    return [
      { id: input.everyoneId, allow: VOICE_USE },
      botOverwrite(input.botId, true),
    ]
  }

  const allow = [...TEXT_READ]
  const deny: bigint[] = [PermissionFlagsBits.CreatePrivateThreads]
  if (input.canMentionEveryone !== false) deny.push(PermissionFlagsBits.MentionEveryone)

  if (input.access === 'read-only') {
    deny.push(
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.SendMessagesInThreads,
      PermissionFlagsBits.CreatePublicThreads,
    )
  } else {
    allow.push(...TEXT_SEND)
  }

  const overwrites: OverwriteResolvable[] = [
    { id: input.everyoneId, allow, deny },
    botOverwrite(input.botId, false),
  ]

  if (input.access === 'member') {
    // The member gate replaces the public allow with a role-only allow.
    overwrites[0] = {
      id: input.everyoneId,
      deny: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.CreatePrivateThreads,
        ...(input.canMentionEveryone === false ? [] : [PermissionFlagsBits.MentionEveryone]),
      ],
    }
    if (input.memberRoleId) overwrites.push({ id: input.memberRoleId, allow: [...TEXT_READ, ...TEXT_SEND] })
  }

  return overwrites
}

export const CHANNEL_TYPES: Record<ChannelTypeName, ChannelType> = {
  text: ChannelType.GuildText,
  announcement: ChannelType.GuildAnnouncement,
  forum: ChannelType.GuildForum,
  voice: ChannelType.GuildVoice,
}

export function compatibleType(actual: ChannelType, expected: ChannelTypeName): boolean {
  const wanted = CHANNEL_TYPES[expected]
  if (actual === wanted) return true
  // Community is required for forums and announcement channels. A text
  // fallback is a documented, idempotent outcome.
  if (wanted === ChannelType.GuildAnnouncement && actual === ChannelType.GuildText) return true
  if (wanted === ChannelType.GuildForum && actual === ChannelType.GuildText) return true
  return false
}
