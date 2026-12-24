import { Collection, ChannelType, type Guild } from 'discord.js'
import type { CategorySpec, ChannelSpec, Preset, RoleSpec } from '../../src/types'
import type { LoadedPreset } from '../../src/preset'
import type { Config } from '../../src/config'

interface FakeRole {
  id: string
  name: string
  position: number
  rawPosition: number
  color: number
  mentionable: boolean
  hoist: boolean
  permissions: { has(bit: bigint): boolean; bitfield: bigint }
  setPermissions(bitfield: bigint): Promise<void>
  setColor(color: number): Promise<void>
  setMentionable(value: boolean): Promise<void>
  setHoist(value: boolean): Promise<void>
}

interface FakeMessage {
  id: string
  content: string
  author: { id: string }
  pinned: boolean
  embeds: unknown[]
  components: unknown[]
  edit(options: Record<string, unknown>): Promise<void>
  pin(): Promise<void>
  delete(): Promise<void>
}

interface FakeChannel {
  id: string
  name: string
  type: ChannelType
  parentId: string | null
  position: number
  topic: string | null
  rateLimitPerUser: number
  permissionOverwrites: {
    cache: Map<string, { id: string; allow: bigint; deny: bigint }>
    set(overwrites: unknown, reason?: string): Promise<void>
  }
  messages: {
    cache: Map<string, FakeMessage>
    fetch(id: string): Promise<FakeMessage | null>
    fetchPinned(): Promise<Map<string, FakeMessage>>
    send(options: Record<string, unknown>): Promise<FakeMessage>
  }
  send(options: Record<string, unknown>): Promise<FakeMessage>
  threads?: {
    fetch(id: string): Promise<null>
    create(options: Record<string, unknown>): Promise<{ id: string }>
  }
  setName(name: string): Promise<void>
  setParent(id: string, options?: unknown): Promise<void>
  setTopic(topic: string): Promise<void>
  setRateLimitPerUser(seconds: number, reason?: string): Promise<void>
  setPosition(position: number, options?: unknown): Promise<void>
  setAvailableTags(tags: unknown, reason?: string): Promise<void>
  availableTags: { id: string; name: string; moderated: boolean; emoji?: string }[]
}

function bitValue(value: unknown): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') return BigInt(value)
  if (typeof value === 'string') return BigInt(value || '0')
  if (Array.isArray(value)) return value.reduce((sum, item) => sum | bitValue(item), 0n)
  return 0n
}

function messageOptions(options: Record<string, unknown>): {
  content: string
  embeds: unknown[]
  components: unknown[]
} {
  const rawEmbeds = Array.isArray(options.embeds) ? options.embeds : []
  const rawComponents = Array.isArray(options.components) ? options.components : []
  const embeds = rawEmbeds.map((embed) => {
    const value = embed as { data?: unknown; toJSON?: () => unknown }
    return value.data ?? (typeof value.toJSON === 'function' ? value.toJSON() : embed)
  })
  const components = rawComponents.map((component) => {
    const value = component as { data?: unknown; toJSON?: () => unknown }
    return (typeof value.toJSON === 'function' ? value.toJSON() : value.data) ?? component
  })
  return { content: typeof options.content === 'string' ? options.content : '', embeds, components }
}

export function preset(overrides: Partial<Preset> = {}): Preset {
  return {
    schemaVersion: 1,
    id: 'test-preset',
    name: 'Test preset',
    description: 'A preset for setup tests.',
    risk: 'low',
    categories: [{ key: 'community', name: 'Community', purpose: 'General talk' }],
    roles: [
      { key: 'member', name: 'Member', kind: 'member', color: '#112233' },
      { key: 'staff', name: 'Staff', kind: 'staff', color: '#445566' },
    ],
    channels: [
      { key: 'welcome', name: 'welcome', type: 'text', category: 'community', access: 'open' },
      { key: 'rules', name: 'rules', type: 'text', category: 'community', access: 'read-only' },
    ],
    onboarding: {
      welcomeChannel: 'welcome',
      rulesChannel: 'rules',
      roleMenuChannel: 'rules',
      pingMenu: false,
      interestMenu: false,
    },
    automod: { enabled: false, rules: [] },
    copy: { welcome: '# Welcome', rules: '# Rules' },
    ...overrides,
  }
}

export function loadedPreset(value: Preset = preset()): LoadedPreset {
  const map = <T extends { key: string }>(items: T[]) => new Map(items.map((item) => [item.key, item]))
  return {
    path: '/tmp/preset.json',
    dir: '/tmp',
    preset: value,
    copy: new Map(Object.entries(value.copy)),
    categories: map(value.categories as CategorySpec[]),
    roles: map(value.roles as RoleSpec[]),
    channels: map(value.channels as ChannelSpec[]),
  }
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    discordToken: 'token',
    guildId: 'guild-1',
    presetPath: './preset.json',
    databasePath: ':memory:',
    logLevel: 'error',
    logFormat: 'text',
    registerCommands: false,
    moderationEnabled: false,
    preserveLayout: false,
    honeypotTimeoutMinutes: 60,
    joinAlertsEnabled: false,
    joinBurstThreshold: 5,
    joinBurstWindowSeconds: 60,
    helpNudgeEnabled: false,
    helpNudgeHours: 24,
    warningExpiryDays: 90,
    reportStaleHours: 24,
    helpEscalateHours: 48,
    suggestionStaleDays: 30,
    httpEnabled: false,
    httpHost: '127.0.0.1',
    httpPort: 0,
    ownerIds: [],
    channelOverrides: {},
    roleOverrides: {},
    ...overrides,
  }
}

export function fakeGuild(): Guild & {
  calls: {
    createdRoles: number
    createdChannels: number
    setPositions: number
    roleEdits: number
    permissionSets: number
    createdMessages: number
    editedMessages: number
    pinnedMessages: number
    createdAutoMod: number
    editedAutoMod: number
  }
} {
  let roleId = 0
  let channelId = 0
  let messageId = 0
  let autoModId = 0
  const calls = {
    createdRoles: 0,
    createdChannels: 0,
    setPositions: 0,
    roleEdits: 0,
    permissionSets: 0,
    createdMessages: 0,
    editedMessages: 0,
    pinnedMessages: 0,
    createdAutoMod: 0,
    editedAutoMod: 0,
  }
  const roles = new Collection<string, FakeRole>()
  const channels = new Collection<string, FakeChannel>()
  const autoModRules = new Collection<string, Record<string, unknown> & { id: string }>()

  const everyone: FakeRole = {
    id: 'everyone',
    name: '@everyone',
    position: 0,
    rawPosition: 0,
    color: 0,
    mentionable: false,
    hoist: false,
    permissions: { has: (bit) => (everyone.permissions.bitfield & bit) !== 0n, bitfield: 0n },
    setPermissions: async (bitfield) => {
      everyone.permissions.bitfield = bitfield
      calls.roleEdits += 1
    },
    setColor: async () => {},
    setMentionable: async () => {},
    setHoist: async () => {},
  }
  roles.set(everyone.id, everyone)

  const botRole: FakeRole = {
    id: 'bot-role',
    name: 'Bot',
    position: 10,
    rawPosition: 10,
    color: 0,
    mentionable: false,
    hoist: false,
    permissions: { has: () => true, bitfield: 0n },
    setPermissions: async () => {},
    setColor: async () => {},
    setMentionable: async () => {},
    setHoist: async () => {},
  }
  roles.set(botRole.id, botRole)

  const me = {
    permissions: { has: () => true },
    roles: { highest: botRole },
    moderatable: true,
    joinedAt: new Date(),
  }

  const makeRole = (
    name: string,
    options: {
      colors?: { primaryColor?: number }
      color?: number
      permissions?: bigint
      mentionable?: boolean
      hoist?: boolean
    } = {},
  ): FakeRole => {
    const role: FakeRole = {
      id: `role-${++roleId}`,
      name,
      position: 0,
      rawPosition: 0,
      color: options.colors?.primaryColor ?? options.color ?? 0,
      mentionable: options.mentionable ?? false,
      hoist: options.hoist ?? false,
      permissions: { has: (bit) => (role.permissions.bitfield & bit) !== 0n, bitfield: options.permissions ?? 0n },
      setPermissions: async (bitfield) => {
        role.permissions.bitfield = bitfield
        calls.roleEdits += 1
      },
      setColor: async (color) => {
        role.color = color
        calls.roleEdits += 1
      },
      setMentionable: async (value) => {
        role.mentionable = value
        calls.roleEdits += 1
      },
      setHoist: async (value) => {
        role.hoist = value
        calls.roleEdits += 1
      },
    }
    roles.set(role.id, role)
    return role
  }

  const makeMessage = (options: Record<string, unknown>): FakeMessage => {
    const parsed = messageOptions(options)
    const message: FakeMessage = {
      id: `message-${++messageId}`,
      content: parsed.content,
      author: { id: 'bot-user' },
      pinned: false,
      embeds: parsed.embeds,
      components: parsed.components,
      edit: async (update) => {
        const next = messageOptions(update)
        if (update.content !== undefined) message.content = next.content
        if (Array.isArray(update.embeds)) message.embeds = next.embeds
        if (Array.isArray(update.components)) message.components = next.components
        calls.editedMessages += 1
      },
      pin: async () => {
        message.pinned = true
        calls.pinnedMessages += 1
      },
      delete: async () => {},
    }
    return message
  }

  const makeChannel = (options: {
    name: string
    type: ChannelType
    parent?: string | null
    topic?: string | null
    rateLimitPerUser?: number
    permissionOverwrites?: unknown[]
    availableTags?: unknown[]
  }): FakeChannel => {
    const messages = new Map<string, FakeMessage>()
    const overwrites = new Map<string, { id: string; allow: bigint; deny: bigint }>()
    const applyOverwrites = async (values: unknown) => {
      if (!Array.isArray(values)) return
      overwrites.clear()
      for (const raw of values) {
        const entry = raw as { id?: string; allow?: unknown; deny?: unknown }
        if (!entry || typeof entry.id !== 'string') continue
        overwrites.set(entry.id, { id: entry.id, allow: bitValue(entry.allow), deny: bitValue(entry.deny) })
      }
      calls.permissionSets += 1
    }
    const rawTags = Array.isArray(options.availableTags) ? options.availableTags : []
    const channel: FakeChannel = {
      id: `channel-${++channelId}`,
      name: options.name,
      type: options.type,
      parentId: options.parent ?? null,
      position: 0,
      topic: options.topic ?? null,
      rateLimitPerUser: options.rateLimitPerUser ?? 0,
      availableTags: rawTags.map((tag, index) => {
        const info = tag as { name?: string; id?: string; moderated?: boolean; emoji?: string }
        return {
          id: info.id ?? `tag-${index + 1}`,
          name: info.name ?? '',
          moderated: info.moderated ?? false,
          emoji: info.emoji,
        }
      }),
      permissionOverwrites: {
        cache: overwrites,
        set: applyOverwrites,
      },
      messages: {
        cache: messages,
        fetch: async (id) => messages.get(id) ?? null,
        fetchPinned: async () => new Map([...messages.entries()].filter(([, message]) => message.pinned)),
        send: async (payload) => channel.send(payload),
      },
      send: async (payload) => {
        calls.createdMessages += 1
        const message = makeMessage(payload)
        messages.set(message.id, message)
        return message
      },
      setName: async (name) => {
        channel.name = name
      },
      setParent: async (id) => {
        channel.parentId = id
      },
      setTopic: async (topic) => {
        channel.topic = topic
      },
      setRateLimitPerUser: async (seconds) => {
        channel.rateLimitPerUser = seconds
      },
      setPosition: async (position) => {
        channel.position = position
      },
      setAvailableTags: async (tags) => {
        if (!Array.isArray(tags)) return
        channel.availableTags = tags.map((tag, index) => {
          const info = tag as { name?: string; id?: string; moderated?: boolean; emoji?: string }
          return {
            id: info.id ?? `tag-${index + 1}`,
            name: info.name ?? '',
            moderated: info.moderated ?? false,
            emoji: info.emoji,
          }
        })
      },
    }
    if (options.permissionOverwrites) applyOverwrites(options.permissionOverwrites)
    if (options.type === ChannelType.GuildForum) {
      channel.threads = {
        fetch: async () => null,
        create: async () => {
          calls.createdMessages += 1
          return { id: `thread-${++messageId}` }
        },
      }
    }
    channels.set(channel.id, channel)
    return channel
  }

  const guild = {
    id: 'guild-1',
    name: 'Test guild',
    description: null as string | null,
    features: [] as string[],
    client: { user: { id: 'bot-user' } },
    welcomeScreen: null as unknown,
    onboarding: { enabled: false, prompts: [] as unknown[] },
    members: {
      me,
      fetchMe: async () => me,
      fetch: async () => me,
    },
    roles: {
      everyone,
      cache: roles,
      fetch: async (id: string) => roles.get(id) ?? null,
      create: async (options: {
        name: string
        colors?: { primaryColor?: number }
        color?: number
        permissions?: bigint
        mentionable?: boolean
        hoist?: boolean
      }) => {
        calls.createdRoles += 1
        return makeRole(options.name, options)
      },
      setPositions: async (positions: { role: string; position: number }[]) => {
        calls.setPositions += 1
        for (const entry of positions) {
          const role = roles.get(entry.role)
          if (role) {
            role.position = entry.position
            role.rawPosition = entry.position
          }
        }
      },
    },
    channels: {
      cache: channels,
      fetch: async (id: string) => channels.get(id) ?? null,
      create: async (options: {
        name: string
        type: ChannelType
        parent?: string | null
        topic?: string | null
        rateLimitPerUser?: number
        permissionOverwrites?: unknown[]
        availableTags?: unknown[]
      }) => {
        calls.createdChannels += 1
        return makeChannel(options)
      },
    },
    autoModerationRules: {
      fetch: async () => autoModRules,
      create: async (options: Record<string, unknown>) => {
        calls.createdAutoMod += 1
        const rule = { ...options, id: `automod-${++autoModId}` }
        const stored = {
          ...rule,
          edit: async (update: Record<string, unknown>) => {
            Object.assign(rule, update)
            calls.editedAutoMod += 1
            return stored
          },
        }
        autoModRules.set(rule.id, stored)
        return stored
      },
    },
    edit: async (options: { description?: string | null }) => {
      if (options.description !== undefined) guild.description = options.description
    },
    editWelcomeScreen: async (options: unknown) => {
      guild.welcomeScreen = options
    },
    editOnboarding: async (options: unknown) => {
      guild.onboarding = options as { enabled: boolean; prompts: unknown[] }
    },
    setVerificationLevel: async () => {},
    setExplicitContentFilter: async () => {},
  }

  return Object.assign(guild as unknown as Guild, { calls })
}
