import { describe, expect, test } from 'bun:test'
import { Logger } from '../src/logger'
import { SetupService } from '../src/setup'
import { Store } from '../src/store'
import { fakeGuild, loadedPreset, testConfig } from './helpers/fake-guild'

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
