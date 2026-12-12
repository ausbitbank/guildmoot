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

interface FakeChannel {
  id: string
  name: string
  type: ChannelType
  parentId: string | null
  position: number
  permissionOverwrites: { set(overwrites: unknown, reason?: string): Promise<void> }
  setName(name: string): Promise<void>
  setParent(id: string, options?: unknown): Promise<void>
  setTopic(topic: string, reason?: string): Promise<void>
  setRateLimitPerUser(seconds: number, reason?: string): Promise<void>
  setPosition(position: number, options?: unknown): Promise<void>
  setAvailableTags(tags: unknown, reason?: string): Promise<void>
  availableTags: { id: string; name: string; moderated: boolean; emoji?: string }[]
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
    registerCommands: false,
    moderationEnabled: false,
    preserveLayout: false,
    honeypotTimeoutMinutes: 60,
    joinAlertsEnabled: false,
    joinBurstThreshold: 5,
    joinBurstWindowSeconds: 60,
    helpNudgeEnabled: false,
    helpNudgeHours: 24,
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
  }
} {
  let roleId = 0
  let channelId = 0
  const calls = { createdRoles: 0, createdChannels: 0, setPositions: 0, roleEdits: 0, permissionSets: 0 }
  const roles = new Collection<string, FakeRole>()
  const channels = new Collection<string, FakeChannel>()

  const everyone: FakeRole = {
    id: 'everyone',
    name: '@everyone',
    position: 0,
    rawPosition: 0,
    color: 0,
    mentionable: false,
    hoist: false,
    permissions: { has: () => true, bitfield: 0n },
    setPermissions: async () => {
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

  const makeRole = (name: string): FakeRole => {
    const role: FakeRole = {
      id: `role-${++roleId}`,
      name,
      position: 0,
      rawPosition: 0,
      color: 0,
      mentionable: false,
      hoist: false,
      permissions: { has: () => true, bitfield: 0n },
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

  const makeChannel = (options: { name: string; type: ChannelType; parent?: string | null }): FakeChannel => {
    const channel: FakeChannel = {
      id: `channel-${++channelId}`,
      name: options.name,
      type: options.type,
      parentId: options.parent ?? null,
      position: 0,
      availableTags: [],
      permissionOverwrites: {
        set: async () => {
          calls.permissionSets += 1
        },
      },
      setName: async (name) => {
        channel.name = name
      },
      setParent: async (id) => {
        channel.parentId = id
      },
      setTopic: async () => {},
      setRateLimitPerUser: async () => {},
      setPosition: async (position) => {
        channel.position = position
      },
      setAvailableTags: async () => {},
    }
    channels.set(channel.id, channel)
    return channel
  }

  const guild = {
    id: 'guild-1',
    name: 'Test guild',
    features: [] as string[],
    client: { user: { id: 'bot-user' } },
    members: {
      me,
      fetchMe: async () => me,
      fetch: async () => me,
    },
    roles: {
      everyone,
      cache: roles,
      fetch: async (id: string) => roles.get(id) ?? null,
      create: async (options: { name: string }) => {
        calls.createdRoles += 1
        return makeRole(options.name)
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
      create: async (options: { name: string; type: ChannelType; parent?: string | null }) => {
        calls.createdChannels += 1
        return makeChannel(options)
      },
    },
    autoModerationRules: {
      fetch: async () => new Collection(),
      create: async () => ({ id: 'automod-1' }),
    },
    edit: async () => {},
    editWelcomeScreen: async () => {},
    editOnboarding: async () => {},
    setVerificationLevel: async () => {},
    setExplicitContentFilter: async () => {},
  }

  return Object.assign(guild as unknown as Guild, { calls })
}
