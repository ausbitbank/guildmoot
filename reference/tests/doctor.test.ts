import { describe, expect, test } from 'bun:test'
import { auditGuild, buildDoctorReport } from '../src/doctor'
import { Logger } from '../src/logger'
import { SetupService } from '../src/setup'
import { Store } from '../src/store'
import { fakeGuild, loadedPreset, preset, testConfig } from './helpers/fake-guild'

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
      await new SetupService(guild.client, testConfig(), loadedPreset(), store, new Logger('error')).setupGuild(guild)
      const checks = await auditGuild(guild, loadedPreset(), testConfig(), store)
      expect(checks.some((check) => check.name === 'Role: Member' && check.ok)).toBe(true)
      expect(checks.some((check) => check.name === 'Channel: #welcome' && check.ok)).toBe(true)
    } finally {
      store.close()
    }
  })

  test('reports managed role and channel drift and emits a stable JSON report', async () => {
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
            topic: 'Hello',
            slowmodeSeconds: 10,
          },
          { key: 'rules', name: 'rules', type: 'text', category: 'community', access: 'read-only' },
        ],
      })
      await new SetupService(guild.client, testConfig(), loadedPreset(value), store, new Logger('error')).setupGuild(
        guild,
      )
      const roleId = store.managed('role', 'member')
      const role = await guild.roles.fetch(roleId!)
      await role!.setColor(0xffffff)
      await role!.setHoist(true)
      const channelId = store.managed('channel', 'welcome')
      const channel = guild.channels.cache.get(channelId!) as unknown as {
        setTopic(topic: string): Promise<void>
        setRateLimitPerUser(seconds: number): Promise<void>
      }
      await channel.setTopic('Drifted topic')
      await channel.setRateLimitPerUser(99)

      const checks = await auditGuild(guild, loadedPreset(value), testConfig(), store)
      const roleDriftCheck = checks.find((check) => check.id === 'role:member:drift')
      expect(roleDriftCheck?.status).toBe('fail')
      expect(roleDriftCheck?.detail).toContain('color')
      expect(roleDriftCheck?.detail).toContain('hoist')
      const channelDriftCheck = checks.find((check) => check.id === 'channel:welcome:drift')
      expect(channelDriftCheck?.status).toBe('fail')
      expect(channelDriftCheck?.detail).toContain('topic')
      expect(channelDriftCheck?.detail).toContain('slowmode')

      const report = buildDoctorReport(checks)
      expect(report.ok).toBe(false)
      expect(Object.keys(report).sort()).toEqual(['checks', 'created', 'failed', 'ok', 'reused', 'updated', 'warnings'])
      for (const entry of report.checks) {
        expect(Object.keys(entry).sort()).toEqual(['detail', 'fix', 'id', 'status'])
      }
    } finally {
      store.close()
    }
  })
})
