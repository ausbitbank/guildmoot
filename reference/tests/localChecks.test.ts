import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { localChecks } from '../src/cli/setup'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'guildmoot-local-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs.length = 0
})

const presetPath = resolve(import.meta.dir, '..', '..', 'presets', 'oss-project', 'preset.json')
const syntheticGuildId = ['1234', '5678', '9012', '345678'].join('')
const syntheticInvite = ['discord.gg', 'realinvite'].join('/')

describe('setup --local checks', () => {
  test('audits preset, data dir, port, and env without logging in', async () => {
    const cwd = tempDir()
    const checks = await localChecks(
      {
        PRESET_PATH: presetPath,
        DATABASE_PATH: ':memory:',
        HTTP_ENABLED: 'false',
        HTTP_PORT: '8790',
        DISCORD_TOKEN: 'placeholder-token-value',
        DISCORD_GUILD_ID: syntheticGuildId,
      },
      cwd,
    )
    const status = (id: string) => checks.find((check) => check.id === id)?.status
    expect(status('preset')).toBe('pass')
    expect(status('data-dir')).toBe('pass')
    expect(status('port')).toBe('pass')
    expect(status('env:token')).toBe('pass')
    expect(status('env:guild-id')).toBe('pass')
    expect(status('copy:placeholders')).toBeDefined()
  })

  test('flags overly permissive .env files and invalid ports', async () => {
    const cwd = tempDir()
    const envPath = join(cwd, '.env')
    writeFileSync(envPath, 'DISCORD_TOKEN=not-a-placeholder\n')
    chmodSync(envPath, 0o644)
    const checks = await localChecks(
      {
        PRESET_PATH: presetPath,
        DATABASE_PATH: ':memory:',
        HTTP_ENABLED: 'false',
        HTTP_PORT: 'nope',
        DISCORD_TOKEN: '',
        DISCORD_GUILD_ID: 'not-an-id',
      },
      cwd,
    )
    expect(checks.find((check) => check.id === 'privacy:env-file')?.status).toBe('fail')
    expect(checks.find((check) => check.id === 'port')?.status).toBe('fail')
    expect(checks.find((check) => check.id === 'env:guild-id')?.status).toBe('fail')
    expect(checks.find((check) => check.id === 'env:token')?.status).toBe('warn')
  })

  test('scans preset copy contents for real invites and secrets', async () => {
    const cwd = tempDir()
    cpSync(resolve(import.meta.dir, '..', '..', 'presets', 'oss-project'), cwd, { recursive: true })
    writeFileSync(join(cwd, 'copy', 'welcome.md'), `Join ${syntheticInvite} for help.\n`)
    const checks = await localChecks(
      {
        PRESET_PATH: join(cwd, 'preset.json'),
        DATABASE_PATH: ':memory:',
        HTTP_ENABLED: 'false',
        DISCORD_TOKEN: 'placeholder-token-value',
        DISCORD_GUILD_ID: syntheticGuildId,
      },
      cwd,
    )
    const privacy = checks.find((check) => check.id === 'privacy:preset-copy')
    expect(privacy?.status).toBe('fail')
    expect(privacy?.detail).toContain('discord-invite')
  })
})
