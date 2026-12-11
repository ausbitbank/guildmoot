import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { checkSecrets, composeEnv, loadFleet, newServer, normaliseFleet, oneOffRunArgs, parseEnv, validateServer } from '../fleet/cli.mjs'
import { accessFromOverwrites, presetFromGuild, slug } from '../fleet/export.mjs'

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

describe('fleet one-off containers', () => {
  test('runs setup and doctor as the host uid and gid', () => {
    assert.deepEqual(oneOffRunArgs('setup', '1000:1000'), [
      'run', '--rm', '--no-deps', '--user', '1000:1000', 'bot', 'bun', 'run', 'setup',
    ])
    assert.deepEqual(oneOffRunArgs('doctor', undefined), ['run', '--rm', '--no-deps', 'bot', 'bun', 'run', 'doctor'])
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


describe('fleet new', () => {
  test('scaffolds a server, picks the next ports, and writes paired secrets', () => {
    const root = fleetRoot({ alpha: { botPort: 8800, sourcesPort: 8801 } })
    const result = newServer(root, {
      name: 'beta',
      preset: 'oss-project',
      displayName: 'Beta Project',
      repo: 'example/beta',
      guildId: '1234567890123456',
      ownerId: '2234567890123456',
    })
    assert.deepEqual(result.ports, [8802, 8803])
    assert.deepEqual(result.errors, [])
    assert.ok(result.sourcesCreated)
    assert.ok(result.botEnvCreated)
    assert.ok(result.sourcesEnvCreated)

    const preset = JSON.parse(readFileSync(join(root, 'servers/beta/preset/preset.json'), 'utf8'))
    assert.equal(preset.id, 'beta')
    assert.equal(preset.name, 'Beta Project')
    const copy = readFileSync(join(root, 'servers/beta/preset/copy/welcome.md'), 'utf8')
    assert.match(copy, /Welcome to Beta Project/)
    assert.doesNotMatch(copy, /\[PROJECT\]/)

    const fleet = JSON.parse(readFileSync(join(root, 'fleet.json'), 'utf8'))
    assert.deepEqual(fleet.servers.beta, { botPort: 8802, sourcesPort: 8803 })

    const bot = parseEnv(readFileSync(join(root, 'servers/beta/bot.env'), 'utf8'))
    const sources = parseEnv(readFileSync(join(root, 'servers/beta/sources.env'), 'utf8'))
    assert.equal(bot.ANNOUNCE_TOKEN, sources.ANNOUNCE_TOKEN)
    assert.equal(bot.SOURCES_ADMIN_TOKEN, sources.ADMIN_TOKEN)
    assert.equal(bot.DISCORD_GUILD_ID, '1234567890123456')
    assert.equal(bot.DISCORD_TOKEN, '')
    assert.equal(bot.OWNER_DISCORD_IDS, '2234567890123456')
    assert.equal(bot.SOURCE_URL, 'https://github.com/example/beta')

    const sourcesConfig = JSON.parse(readFileSync(join(root, 'servers/beta/sources.json'), 'utf8'))
    assert.equal(sourcesConfig.sources[0].repo, 'example/beta')
    assert.equal(sourcesConfig.digests[0].repo, 'example/beta')
    assert.equal(sourcesConfig.http.port, 8797)
  })

  test('refuses an existing server without force, and force keeps existing secrets', () => {
    const root = fleetRoot({ alpha: { botPort: 8800, sourcesPort: 8801 } })
    newServer(root, { name: 'beta', preset: 'oss-project' })
    const envPath = join(root, 'servers/beta/bot.env')
    const original = readFileSync(envPath, 'utf8')
    assert.throws(() => newServer(root, { name: 'beta' }), /already/) 
    const result = newServer(root, { name: 'beta', preset: 'oss-project', force: true, displayName: 'Beta Again' })
    assert.equal(result.botEnvCreated, false)
    assert.equal(readFileSync(envPath, 'utf8'), original)
    const preset = JSON.parse(readFileSync(join(root, 'servers/beta/preset/preset.json'), 'utf8'))
    assert.equal(preset.name, 'Beta Again')
  })

  test('rejects an unknown preset and a bad server name', () => {
    const root = fleetRoot({ alpha: { botPort: 8800, sourcesPort: 8801 } })
    assert.throws(() => newServer(root, { name: 'beta', preset: 'nope' }), /unknown preset/)
    assert.throws(() => newServer(root, { name: 'Bad Name' }), /lowercase kebab-case/)
  })
})
describe('fleet server export', () => {
  const guild = { id: '1000', name: 'Example Community', description: null, verification_level: 2, explicit_content_filter: 2 }
  const everyone = (deny = 0n, allow = 0n) => ({ id: '1000', type: 0, deny: deny.toString(), allow: allow.toString() })
  const channels = [
    { id: 'c1', type: 4, name: '📣 Updates', permission_overwrites: [] },
    { id: 'c2', type: 5, name: 'announcements', parent_id: 'c1', topic: 'News', permission_overwrites: [everyone(1n << 11n)] },
    { id: 'c3', type: 15, name: 'help', parent_id: 'c1', topic: 'Help', permission_overwrites: [], available_tags: [{ name: 'question' }] },
    { id: 'c4', type: 0, name: 'general', parent_id: 'c1', topic: 'Chat', permission_overwrites: [] },
    { id: 'c5', type: 2, name: 'General', parent_id: 'c1', permission_overwrites: [] },
    { id: 'c6', type: 0, name: 'mod-log', parent_id: 'c1', topic: 'Staff', permission_overwrites: [everyone(1n << 10n)] },
  ]
  const roles = [
    { id: 'r1', name: 'Moderator', position: 3, mentionable: false, permissions: (1n << 13n).toString(), colors: { primary_color: 0x1f883d } },
    { id: 'r2', name: 'Updates', position: 2, mentionable: true, permissions: '0', colors: { primary_color: 0x2f81f7 } },
    { id: 'r3', name: 'Developer', position: 1, mentionable: false, permissions: '0', colors: { primary_color: 0x0b7285 } },
  ]
  const rules = [
    {
      trigger_type: 1,
      name: 'Example Community · Invite links',
      actions: [
        { type: 1, metadata: { custom_message: 'No invites.' } },
        { type: 2, metadata: {} },
      ],
      trigger_metadata: { keyword_filter: ['discord.gg/'], regex_patterns: [] },
    },
  ]

  const preset = presetFromGuild({
    guild,
    channels,
    roles,
    rules,
    onboarding: null,
    welcome: null,
    commands: [{ name: 'status', description: 'Status' }, { name: 'help', description: 'Help' }],
    starterByChannel: {},
    copyFiles: { welcome: 'copy/welcome.md', rules: 'copy/rules.md' },
  })

  const channel = (name) => preset.channels.find((entry) => entry.name === name)
  const role = (name) => preset.roles.find((entry) => entry.name === name)

  test('separates the text and voice channels that share a name', () => {
    const names = preset.channels.map((entry) => entry.name)
    assert.equal(new Set(names).size, names.length)
    assert.ok(names.includes('general-voice'))
  })

  test('maps access, kinds, forum tags, and the automod rule', () => {
    assert.equal(channel('announcements')?.access, 'read-only')
    assert.equal(channel('mod-log')?.access, 'staff')
    assert.deepEqual(channel('help')?.forumTags, ['question'])
    assert.equal(role('Moderator')?.kind, 'staff')
    assert.equal(role('Updates')?.kind, 'ping')
    assert.equal(role('Developer')?.kind, 'interest')
    assert.equal(role('Updates')?.selfServe?.menu, 'ping')
    const rule = preset.automod.rules[0]
    assert.equal(rule.trigger, 'keyword')
    assert.deepEqual(rule.actions, ['block', 'alert'])
    assert.deepEqual(rule.keywords, ['discord.gg/'])
    assert.equal(rule.customMessage, 'No invites.')
    assert.equal(preset.automod.modlogChannel, 'mod-log')
  })

  test('maps staff commands and keeps public ones public', () => {
    const status = preset.commands.find((command) => command.name === 'status')
    assert.equal(status?.audience, 'staff')
    assert.equal(status?.permission, 'ManageGuild')
    const help = preset.commands.find((command) => command.name === 'help')
    assert.equal(help?.audience, 'everyone')
  })

  test('slugifies names and reads access from overwrites', () => {
    assert.equal(slug('📣 Updates'), 'updates')
    assert.equal(accessFromOverwrites({ permission_overwrites: [everyone(1n << 10n)] }, '1000'), 'staff')
    assert.equal(accessFromOverwrites({ permission_overwrites: [everyone(1n << 11n)] }, '1000'), 'read-only')
    assert.equal(accessFromOverwrites({ permission_overwrites: [] }, '1000'), 'open')
  })
})
