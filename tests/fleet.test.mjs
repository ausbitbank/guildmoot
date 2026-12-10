import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { checkSecrets, composeEnv, loadFleet, normaliseFleet, parseEnv, validateServer } from '../fleet/cli.mjs'

const presetDir = fileURLToPath(new URL('../presets/oss-project', import.meta.url))

function fleetRoot(servers) {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-fleet-'))
  writeFileSync(join(root, 'fleet.json'), JSON.stringify({ schemaVersion: 1, servers }))
  return root
}

function sourcesFile(content) {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-sources-'))
  const path = join(root, 'sources.json')
  writeFileSync(path, JSON.stringify(content))
  return path
}

describe('fleet configuration', () => {
  test('derives server paths from the name', () => {
    const fleet = normaliseFleet(
      { schemaVersion: 1, servers: { alpha: { botPort: 8800, sourcesPort: 8801 } } },
      { root: '/srv/fleet' },
    )
    const [server] = fleet.servers
    assert.equal(server.serverDir, '/srv/fleet/servers/alpha')
    assert.equal(server.presetDir, '/srv/fleet/servers/alpha/preset')
    assert.equal(server.botEnv, '/srv/fleet/servers/alpha/bot.env')
    assert.equal(server.dataDir, '/srv/fleet/data/alpha')
  })

  test('rejects duplicate host ports across servers', () => {
    assert.throws(
      () =>
        normaliseFleet({
          schemaVersion: 1,
          servers: {
            alpha: { botPort: 8800, sourcesPort: 8801 },
            beta: { botPort: 8801, sourcesPort: 8802 },
          },
        }),
      /port 8801/,
    )
  })

  test('rejects one port for both services', () => {
    assert.throws(
      () => normaliseFleet({ schemaVersion: 1, servers: { alpha: { botPort: 8800, sourcesPort: 8800 } } }),
      /reuses one port/,
    )
  })

  test('requires at least one server', () => {
    assert.throws(() => normaliseFleet({ schemaVersion: 1, servers: {} }), /no servers/)
  })

  test('loads fleet.json from the root', () => {
    const fleet = loadFleet(fleetRoot({ alpha: { botPort: 8800, sourcesPort: 8801 } }))
    assert.equal(fleet.servers[0].name, 'alpha')
    assert.equal(fleet.servers[0].botPort, 8800)
  })

  test('builds compose variables with absolute paths', () => {
    const fleet = normaliseFleet(
      { schemaVersion: 1, servers: { alpha: { botPort: 8800, sourcesPort: 8801 } } },
      { root: '/srv/fleet' },
    )
    assert.deepEqual(composeEnv(fleet.servers[0], 'guildmoot-abc'), {
      SERVER: 'alpha',
      SERVER_DIR: '/srv/fleet/servers/alpha',
      PRESET_DIR: '/srv/fleet/servers/alpha/preset',
      SOURCES_CONFIG: '/srv/fleet/servers/alpha/sources.json',
      DATA_DIR: '/srv/fleet/data/alpha',
      BACKUP_DIR: '/srv/fleet/backups/alpha',
      BOT_PORT: '8800',
      SOURCES_PORT: '8801',
      IMAGE_TAG: 'guildmoot-abc',
    })
  })
})

describe('fleet secrets', () => {
  test('parses KEY=VALUE and ignores comments', () => {
    assert.deepEqual(parseEnv('# note\nA=1\n\nB=two=three\n'), { A: '1', B: 'two=three' })
  })

  test('rejects mismatched paired tokens', () => {
    const root = mkdtempSync(join(tmpdir(), 'guildmoot-secrets-'))
    const botEnv = join(root, 'bot.env')
    const sourcesEnv = join(root, 'sources.env')
    writeFileSync(botEnv, 'DISCORD_TOKEN=one\nDISCORD_GUILD_ID=1\nANNOUNCE_TOKEN=a\nSOURCES_ADMIN_TOKEN=b\n')
    writeFileSync(sourcesEnv, 'ANNOUNCE_TOKEN=c\nADMIN_TOKEN=d\n')
    const errors = checkSecrets({ name: 'alpha', botEnv, sourcesEnv })
    assert.ok(errors.includes('alpha: ANNOUNCE_TOKEN differs between bot.env and sources.env'))
    assert.ok(errors.includes('alpha: SOURCES_ADMIN_TOKEN (bot) must equal ADMIN_TOKEN (sources)'))
  })

  test('rejects missing keys and accepts a matched pair', () => {
    const root = mkdtempSync(join(tmpdir(), 'guildmoot-secrets-'))
    const botEnv = join(root, 'bot.env')
    const sourcesEnv = join(root, 'sources.env')
    writeFileSync(botEnv, 'DISCORD_TOKEN=one\nDISCORD_GUILD_ID=1\nANNOUNCE_TOKEN=a\nSOURCES_ADMIN_TOKEN=b\n')
    writeFileSync(sourcesEnv, 'ADMIN_TOKEN=b\n')
    assert.ok(checkSecrets({ name: 'alpha', botEnv, sourcesEnv }).includes('alpha: sources.env is missing ANNOUNCE_TOKEN'))

    writeFileSync(sourcesEnv, 'ANNOUNCE_TOKEN=a\nADMIN_TOKEN=b\n')
    assert.deepEqual(checkSecrets({ name: 'alpha', botEnv, sourcesEnv }), [])
  })
})

describe('fleet preset validation', () => {
  test('accepts a preset with a known channel key and the internal port', () => {
    const sourcesConfig = sourcesFile({
      schemaVersion: 1,
      bot: { token: '${ANNOUNCE_TOKEN}' },
      http: { port: 8797 },
      sources: [{ id: 'one', type: 'rss', url: 'https://example.com/feed.xml', channelKey: 'announcements' }],
    })
    const result = validateServer({ name: 'alpha', presetDir, sourcesConfig, botEnv: '/none', sourcesEnv: '/none' })
    assert.deepEqual(result.errors, [])
  })

  test('rejects a source that posts to a channel the preset does not define', () => {
    const sourcesConfig = sourcesFile({
      schemaVersion: 1,
      bot: { token: '${ANNOUNCE_TOKEN}' },
      http: { port: 8797 },
      sources: [{ id: 'one', type: 'rss', url: 'https://example.com/feed.xml', channelKey: 'nowhere' }],
    })
    const result = validateServer({ name: 'alpha', presetDir, sourcesConfig, botEnv: '/none', sourcesEnv: '/none' })
    assert.ok(result.errors.some((error) => error.includes('unknown channel key "nowhere"')))
  })

  test('rejects a sources config that keeps its own host port', () => {
    const sourcesConfig = sourcesFile({
      schemaVersion: 1,
      bot: { token: '${ANNOUNCE_TOKEN}' },
      http: { port: 8794 },
      sources: [{ id: 'one', type: 'rss', url: 'https://example.com/feed.xml', channelKey: 'announcements' }],
    })
    const result = validateServer({ name: 'alpha', presetDir, sourcesConfig, botEnv: '/none', sourcesEnv: '/none' })
    assert.ok(result.errors.some((error) => error.includes('must be 8797')))
  })
})
