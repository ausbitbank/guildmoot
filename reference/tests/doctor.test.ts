import { describe, expect, test } from 'bun:test'
import { auditGuild } from '../src/doctor'
import { Store } from '../src/store'
import { fakeGuild, loadedPreset, testConfig } from './helpers/fake-guild'

describe('doctor audit', () => {
  test('reports missing preset entities instead of throwing', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const checks = await auditGuild(guild, loadedPreset(), testConfig(), store)
      expect(checks.some((check) => check.name === 'Role: Member' && !check.ok)).toBe(true)
      expect(checks.some((check) => check.name === 'Channel: #welcome' && !check.ok)).toBe(true)
      expect(checks.some((check) => check.name === 'Member: Pin Messages')).toBe(true)
    } finally {
      store.close()
    }
  })

  test('passes entity checks after a successful setup', async () => {
    const guild = fakeGuild()
    const store = Store.open(':memory:', 'guild-1')
    try {
      const { SetupService } = await import('../src/setup')
      await new SetupService(
        guild.client,
        testConfig(),
        loadedPreset(),
        store,
        new (await import('../src/logger')).Logger('error'),
      ).setupGuild(guild)
      const checks = await auditGuild(guild, loadedPreset(), testConfig(), store)
      expect(checks.some((check) => check.name === 'Role: Member' && check.ok)).toBe(true)
      expect(checks.some((check) => check.name === 'Channel: #welcome' && check.ok)).toBe(true)
    } finally {
      store.close()
    }
  })
})
