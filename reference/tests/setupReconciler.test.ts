import { describe, expect, test } from 'bun:test'
import { Logger } from '../src/logger'
import { SetupService } from '../src/setup'
import { Store } from '../src/store'
import { fakeGuild, loadedPreset, preset, testConfig } from './helpers/fake-guild'

interface FakeStarterChannel {
  messages: { cache: Map<string, { content: string; embeds: unknown[]; pinned: boolean }> }
}

describe('setup reconciler', () => {
  test('creates once and reuses on the next run without duplicating entities', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const service = new SetupService(guild.client, testConfig(), loadedPreset(), store, new Logger('error'))

      const first = await service.setupGuild(guild)
      expect(first.created.length).toBeGreaterThan(0)
      expect(first.warnings).toEqual([])
      const roleCount = guild.roles.cache.size
      const channelCount = guild.channels.cache.size

      const second = await service.setupGuild(guild)
      expect(second.created).toEqual([])
      expect(second.reused.length).toBe(first.created.length)
      expect(guild.roles.cache.size).toBe(roleCount)
      expect(guild.channels.cache.size).toBe(channelCount)
      expect(guild.calls.createdRoles).toBe(roleCount - 2)
      expect(guild.calls.createdChannels).toBe(channelCount)
    } finally {
      store.close()
    }
  })

  test('adopts an existing pinned starter embed when the stored starter id is missing', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const value = preset({
        channels: [
          {
            key: 'welcome',
            name: 'welcome',
            type: 'text',
            category: 'community',
            access: 'open',
            starters: ['welcome'],
          },
          { key: 'rules', name: 'rules', type: 'text', category: 'community', access: 'read-only' },
        ],
        copy: { welcome: 'Welcome to the server.', rules: '# Rules' },
      })
      const service = new SetupService(guild.client, testConfig(), loadedPreset(value), store, new Logger('error'))
      const first = await service.setupGuild(guild)
      const channel = guild.channels.cache.get(first.channels.welcome)!
      // fake-guild does not export the test channel shape
      const channelWithMessages = channel as unknown as FakeStarterChannel
      const messages = channelWithMessages.messages
      const starterId = store.managed('starter', 'welcome:welcome')!
      const legacy = messages.cache.get(starterId)!
      legacy.content = ''
      legacy.embeds = [{ description: 'Welcome to the server.' }]
      legacy.pinned = true
      store.deleteManaged('starter', 'welcome:welcome')
      const before = {
        created: guild.calls.createdMessages,
        edited: guild.calls.editedMessages,
        pinned: guild.calls.pinnedMessages,
      }

      const second = await service.setupGuild(guild)
      expect(second.created).not.toContain('starter:welcome:welcome')
      expect(second.reused).toContain('starter:welcome:welcome')
      expect(second.updated).not.toContain('starter:welcome:welcome')
      expect(guild.calls.createdMessages).toBe(before.created)
      expect(guild.calls.editedMessages).toBe(before.edited)
      expect(guild.calls.pinnedMessages).toBe(before.pinned)
      expect(store.managed('starter', 'welcome:welcome')).toBe(starterId)
      expect(legacy.content).toBe('')
      expect(legacy.embeds).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  test('preserve layout reuses existing entities without reordering or editing permissions', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const first = new SetupService(guild.client, testConfig(), loadedPreset(), store, new Logger('error'))
      await first.setupGuild(guild)
      const before = {
        positions: guild.calls.setPositions,
        roleEdits: guild.calls.roleEdits,
        permissionSets: guild.calls.permissionSets,
      }

      const preserve = new SetupService(
        guild.client,
        testConfig({ preserveLayout: true }),
        loadedPreset(),
        store,
        new Logger('error'),
      )
      const second = await preserve.setupGuild(guild)
      expect(second.created).toEqual([])
      expect(guild.calls.setPositions).toBe(before.positions)
      expect(guild.calls.roleEdits).toBe(before.roleEdits)
      expect(guild.calls.permissionSets).toBe(before.permissionSets)
    } finally {
      store.close()
    }
  })

  test('dry-run plans creates and updates without mutating Discord', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const service = new SetupService(guild.client, testConfig(), loadedPreset(), store, new Logger('error'))
      const result = await service.setupGuild(guild, { dryRun: true })
      expect(result.created.length).toBeGreaterThan(0)
      expect(result.failed).toEqual([])
      expect(guild.calls.createdRoles).toBe(0)
      expect(guild.calls.createdChannels).toBe(0)
      expect(guild.calls.createdMessages).toBe(0)
      expect(guild.calls.createdAutoMod).toBe(0)
      expect(guild.calls.roleEdits).toBe(0)
      expect(guild.calls.permissionSets).toBe(0)
      expect(guild.calls.setPositions).toBe(0)
      expect(guild.roles.cache.size).toBe(2)
      expect(guild.channels.cache.size).toBe(0)
    } finally {
      store.close()
    }
  })

  test('reconciles role menus in place and only reposts on drift or force', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const value = preset({
        roles: [
          { key: 'member', name: 'Member', kind: 'member', color: '#112233' },
          {
            key: 'updates',
            name: 'Updates',
            kind: 'member',
            color: '#445566',
            selfServe: { menu: 'ping', emoji: '📣' },
          },
        ],
        onboarding: {
          welcomeChannel: 'welcome',
          rulesChannel: 'rules',
          roleMenuChannel: 'rules',
          pingMenu: true,
          interestMenu: false,
        },
      })
      const service = new SetupService(guild.client, testConfig(), loadedPreset(value), store, new Logger('error'))
      const first = await service.setupGuild(guild)
      expect(first.failed).toEqual([])
      const messageId = first.roleMenuMessageIds.ping
      expect(messageId).toBeTruthy()
      const channelId = first.channels.rules
      const channel = guild.channels.cache.get(channelId)!
      const messages = (channel as unknown as { messages: { cache: Map<string, { embeds: unknown[] }> } }).messages
      expect(messages.cache.get(messageId!)?.embeds.length).toBe(1)
      const afterFirst = {
        created: guild.calls.createdMessages,
        edited: guild.calls.editedMessages,
        pinned: guild.calls.pinnedMessages,
      }

      const second = await service.setupGuild(guild)
      expect(second.created).not.toContain('role-menu:ping')
      expect(second.reused).toContain('role-menu:ping')
      expect(second.roleMenuMessageIds.ping).toBe(messageId)
      expect(guild.calls.createdMessages).toBe(afterFirst.created)
      expect(guild.calls.editedMessages).toBe(afterFirst.edited)
      expect(guild.calls.pinnedMessages).toBe(afterFirst.pinned)

      const stored = messages.cache.get(messageId!)!
      stored.embeds = []
      const third = await service.setupGuild(guild)
      expect(third.updated).toContain('role-menu:ping')
      expect(third.roleMenuMessageIds.ping).toBe(messageId)
      expect(guild.calls.createdMessages).toBe(afterFirst.created)
      expect(guild.calls.editedMessages).toBe(afterFirst.edited + 1)
      expect(guild.calls.pinnedMessages).toBe(afterFirst.pinned)

      const forced = await service.postRoleMenus(guild, [], true)
      expect(forced.ping).not.toBe(messageId)
      expect(guild.calls.createdMessages).toBe(afterFirst.created + 1)
      expect(guild.calls.pinnedMessages).toBe(afterFirst.pinned + 1)
    } finally {
      store.close()
    }
  })

  test('refuses to reconcile a different guild', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const service = new SetupService(
        guild.client,
        testConfig({ guildId: 'other' }),
        loadedPreset(),
        store,
        new Logger('error'),
      )
      await expect(service.setupGuild(guild)).rejects.toThrow('different guild')
    } finally {
      store.close()
    }
  })
})
