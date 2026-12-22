import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  adoptServer,
  checkSecrets,
  composeEnv,
  guardOneOffRun,
  loadFleet,
  newServer,
  normaliseFleet,
  oneOffRunArgs,
  parseEnv,
  planFleet,
  removeServer,
  rotateTokens,
  validateCronExpression,
  validateServer,
  validateSourcesConfig,
} from '../fleet/cli.mjs'
import { accessFromOverwrites, presetFromGuild, slug } from '../fleet/export.mjs'

const kitRoot = fileURLToPath(new URL('..', import.meta.url))
const cliPath = join(kitRoot, 'fleet', 'cli.mjs')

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
      'run',
      '--rm',
      '--no-deps',
      '--user',
      '1000:1000',
      'bot',
      'bun',
      'run',
      'setup',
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
    assert.ok(
      checkSecrets({ name: 'alpha', botEnv, sourcesEnv }).includes('alpha: sources.env is missing ANNOUNCE_TOKEN'),
    )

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
  const guild = {
    id: '1000',
    name: 'Example Community',
    description: null,
    verification_level: 2,
    explicit_content_filter: 2,
  }
  const everyone = (deny = 0n, allow = 0n) => ({ id: '1000', type: 0, deny: deny.toString(), allow: allow.toString() })
  const channels = [
    { id: 'c1', type: 4, name: '📣 Updates', permission_overwrites: [] },
    {
      id: 'c2',
      type: 5,
      name: 'announcements',
      parent_id: 'c1',
      topic: 'News',
      permission_overwrites: [everyone(1n << 11n)],
    },
    {
      id: 'c3',
      type: 15,
      name: 'help',
      parent_id: 'c1',
      topic: 'Help',
      permission_overwrites: [],
      available_tags: [{ name: 'question' }],
    },
    { id: 'c4', type: 0, name: 'general', parent_id: 'c1', topic: 'Chat', permission_overwrites: [] },
    { id: 'c5', type: 2, name: 'General', parent_id: 'c1', permission_overwrites: [] },
    {
      id: 'c6',
      type: 0,
      name: 'mod-log',
      parent_id: 'c1',
      topic: 'Staff',
      permission_overwrites: [everyone(1n << 10n)],
    },
  ]
  const roles = [
    {
      id: 'r1',
      name: 'Moderator',
      position: 3,
      mentionable: false,
      permissions: (1n << 13n).toString(),
      colors: { primary_color: 0x1f883d },
    },
    {
      id: 'r2',
      name: 'Updates',
      position: 2,
      mentionable: true,
      permissions: '0',
      colors: { primary_color: 0x2f81f7 },
    },
    {
      id: 'r3',
      name: 'Developer',
      position: 1,
      mentionable: false,
      permissions: '0',
      colors: { primary_color: 0x0b7285 },
    },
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
    commands: [
      { name: 'status', description: 'Status' },
      { name: 'help', description: 'Help' },
    ],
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

const snowflake = (prefix, n) => `${prefix}${String(n).padStart(18 - prefix.length, '0')}`
const ADOPT_GUILD_ID = snowflake('10', 1)
const ADOPT_BOT_ID = snowflake('30', 1)
const OWNER_ID = snowflake('50', 1)
const CLIENT_ID = snowflake('40', 9)
const channelId = (n) => snowflake('11', n)

function adoptFixture() {
  const everyoneId = ADOPT_GUILD_ID
  const moderatorId = snowflake('20', 1)
  const updatesId = snowflake('20', 2)
  const contributorId = snowflake('20', 3)
  const everyoneOverwrite = (deny = '0', allow = '0') => ({ id: everyoneId, type: 0, deny, allow })
  const channels = [
    { id: channelId(1), type: 4, name: 'Start Here', position: 1, permission_overwrites: [] },
    {
      id: channelId(2),
      type: 5,
      name: 'announcements',
      parent_id: channelId(1),
      topic: 'News and releases',
      permission_overwrites: [everyoneOverwrite(String(1n << 11n))],
    },
    {
      id: channelId(3),
      type: 0,
      name: 'welcome',
      parent_id: channelId(1),
      topic: 'Welcome to the community',
      permission_overwrites: [],
    },
    {
      id: channelId(4),
      type: 0,
      name: 'rules',
      parent_id: channelId(1),
      topic: 'Read the rules before posting',
      permission_overwrites: [],
    },
    {
      id: channelId(5),
      type: 0,
      name: 'bot',
      parent_id: channelId(1),
      topic: 'Role menus and commands',
      permission_overwrites: [],
    },
    {
      id: channelId(6),
      type: 0,
      name: 'general',
      parent_id: channelId(1),
      topic: 'General chat',
      permission_overwrites: [],
    },
    {
      id: channelId(7),
      type: 2,
      name: 'general',
      parent_id: channelId(1),
      permission_overwrites: [],
    },
    {
      id: channelId(8),
      type: 0,
      name: 'contributors',
      parent_id: channelId(1),
      topic: 'Contributor area',
      permission_overwrites: [
        everyoneOverwrite(String(1n << 10n)),
        { id: contributorId, type: 0, deny: '0', allow: String(1n << 10n) },
      ],
    },
    {
      id: channelId(9),
      type: 0,
      name: 'mod-log',
      parent_id: channelId(1),
      topic: 'Moderator only',
      permission_overwrites: [everyoneOverwrite(String(1n << 10n))],
    },
    {
      id: channelId(10),
      type: 0,
      name: 'devlog',
      parent_id: channelId(1),
      topic: 'Public updates',
      permission_overwrites: [],
    },
  ]
  const roles = [
    { id: everyoneId, name: '@everyone', position: 0, permissions: '0', mentionable: false },
    {
      id: moderatorId,
      name: 'Moderator',
      position: 3,
      permissions: String((1n << 3n) | (1n << 5n)),
      mentionable: false,
    },
    { id: updatesId, name: 'Updates', position: 2, permissions: '0', mentionable: true },
    { id: contributorId, name: 'Contributor', position: 1, permissions: '0', mentionable: false },
  ]
  return {
    guildId: ADOPT_GUILD_ID,
    guild: {
      id: everyoneId,
      name: 'Adopt Fixture',
      description: 'A synthetic community used to test adoption end to end.',
      verification_level: 1,
      explicit_content_filter: 2,
    },
    channels,
    roles,
    onboarding: {
      enabled: true,
      default_channel_ids: channels
        .filter((channel) => channel.type === 0)
        .slice(0, 7)
        .map((channel) => channel.id),
      prompts: [
        {
          title: 'Pick your path',
          required: true,
          options: [{ title: 'Contributor', role_ids: [contributorId], channel_ids: [channelId(8)] }],
        },
      ],
    },
    pins: {
      [channelId(5)]: {
        items: [
          {
            message: {
              author: { bot: true },
              content: 'Choose update pings',
              components: [
                {
                  components: [
                    {
                      custom_id: 'rolemenu:ping',
                      options: [{ label: 'Updates', emoji: { name: 'bell' } }],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    },
  }
}

function adoptFetch(fixture) {
  return async (url) => {
    const path = new URL(url).pathname
    const ok = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) })
    const missing = () => ({ ok: false, status: 404, json: async () => ({}), text: async () => 'not found' })
    if (path === '/api/v10/users/@me') return ok({ id: ADOPT_BOT_ID })
    if (path === `/api/v10/guilds/${fixture.guildId}`) return ok(fixture.guild)
    if (path === `/api/v10/guilds/${fixture.guildId}/channels`) return ok(fixture.channels)
    if (path === `/api/v10/guilds/${fixture.guildId}/roles`) return ok(fixture.roles)
    if (path === `/api/v10/guilds/${fixture.guildId}/auto-moderation/rules`) return ok([])
    if (path === `/api/v10/guilds/${fixture.guildId}/onboarding`) return ok(fixture.onboarding)
    const pins = /^\/api\/v10\/channels\/(\d+)\/messages\/pins$/.exec(path)
    if (pins) return fixture.pins[pins[1]] ? ok(fixture.pins[pins[1]]) : missing()
    return missing()
  }
}

function writeTokenEnv() {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-token-env-'))
  const path = join(root, 'bot.env')
  writeFileSync(
    path,
    [
      'DISCORD_TOKEN=synthetic-discord-token',
      `DISCORD_CLIENT_ID=${CLIENT_ID}`,
      `DISCORD_GUILD_ID=${ADOPT_GUILD_ID}`,
      `OWNER_DISCORD_IDS=${OWNER_ID}`,
      '',
    ].join('\n'),
  )
  return path
}

function fakeDocker(scriptBody, root = mkdtempSync(join(tmpdir(), 'guildmoot-docker-'))) {
  const path = join(root, 'fake-docker.sh')
  writeFileSync(path, `#!/bin/sh\n${scriptBody}\n`)
  chmodSync(path, 0o755)
  return path
}

function validServer(root, options = {}) {
  const result = newServer(root, {
    name: 'alpha',
    repo: 'example/alpha',
    guildId: ADOPT_GUILD_ID,
    ownerId: OWNER_ID,
    ports: '8900,8901',
    ...options,
  })
  const fleet = loadFleet(root, { root })
  const server = fleet.servers.find((entry) => entry.name === result.name)
  writeFileSync(
    server.botEnv,
    readFileSync(server.botEnv, 'utf8')
      .replace(/^DISCORD_TOKEN=.*$/m, 'DISCORD_TOKEN=synthetic-discord-token')
      .replace(/^DISCORD_GUILD_ID=.*$/m, `DISCORD_GUILD_ID=${ADOPT_GUILD_ID}`),
  )
  return { root, fleet, server }
}

describe('fleet adopt', () => {
  test('exports a guild, validates the preset, registers ports, and creates paired secrets', async () => {
    const root = fleetRoot({ existing: { botPort: 8800, sourcesPort: 8801 } })
    const fixture = adoptFixture()
    const tokenEnv = writeTokenEnv()
    const result = await adoptServer(root, {
      name: 'adopted',
      tokenEnv,
      repo: 'example/adopted',
      preset: 'oss-project',
      fetchImpl: adoptFetch(fixture),
    })
    assert.equal(result.dryRun, false)
    assert.deepEqual(result.ports, [8802, 8803])
    assert.equal(result.files.preset, 'written')
    assert.equal(result.files.sourcesConfig, 'written')
    assert.equal(result.files.botEnv, 'written')
    assert.equal(result.files.sourcesEnv, 'written')
    assert.equal(JSON.stringify(result).includes('synthetic-discord-token'), false)

    const fleet = loadFleet(root, { root })
    const server = fleet.servers.find((entry) => entry.name === 'adopted')
    assert.equal(server.botPort, 8802)
    assert.equal(server.sourcesPort, 8803)

    const preset = JSON.parse(readFileSync(join(server.presetDir, 'preset.json'), 'utf8'))
    assert.equal(preset.id, 'adopted')
    const keys = preset.channels.map((channel) => channel.key)
    assert.equal(new Set(keys).size, keys.length)
    const contributors = preset.channels.find((channel) => channel.name === 'contributors')
    const contributorRole = preset.roles.find((role) => role.name === 'Contributor')
    assert.equal(contributors.access, 'member')
    assert.equal(contributors.memberRole, contributorRole.key)
    assert.equal(contributorRole.kind, 'member')
    assert.equal(preset.roles.find((role) => role.name === 'Updates')?.selfServe?.menu, 'ping')

    const channelKeys = new Set(keys)
    const roleKeys = new Set(preset.roles.map((role) => role.key))
    assert.ok(channelKeys.has(preset.onboarding.welcomeChannel))
    assert.ok(channelKeys.has(preset.onboarding.rulesChannel))
    assert.ok(channelKeys.has(preset.onboarding.roleMenuChannel))
    assert.equal(preset.onboarding.welcomeChannel, 'welcome')
    assert.equal(preset.onboarding.rulesChannel, 'rules')
    assert.equal(preset.onboarding.roleMenuChannel, 'bot')
    assert.equal(preset.onboarding.nativeOnboarding.enabled, true)
    for (const channel of preset.onboarding.nativeOnboarding.defaultChannels) {
      assert.ok(channelKeys.has(channel))
    }
    for (const option of preset.onboarding.nativeOnboarding.options) {
      for (const role of option.roles) assert.ok(roleKeys.has(role))
      for (const channel of option.channels) assert.ok(channelKeys.has(channel))
    }

    const validation = validateServer(server, { requireSecrets: true, strict: true })
    assert.deepEqual(validation.errors, [])

    const sources = JSON.parse(readFileSync(server.sourcesConfig, 'utf8'))
    assert.equal(sources.http.port, 8797)
    assert.equal(sources.sources[0].repo, 'example/adopted')
    assert.equal(statSync(server.botEnv).mode & 0o777, 0o600)
    assert.equal(statSync(server.sourcesEnv).mode & 0o777, 0o600)
    const bot = parseEnv(readFileSync(server.botEnv, 'utf8'))
    const sourceEnv = parseEnv(readFileSync(server.sourcesEnv, 'utf8'))
    assert.equal(bot.DISCORD_TOKEN, 'synthetic-discord-token')
    assert.equal(bot.ANNOUNCE_TOKEN, sourceEnv.ANNOUNCE_TOKEN)
    assert.equal(bot.SOURCES_ADMIN_TOKEN, sourceEnv.ADMIN_TOKEN)
    assert.ok(bot.ANNOUNCE_TOKEN.length >= 32)
  })

  test('dry run reports the plan without writing files or changing fleet.json', async () => {
    const root = fleetRoot({ existing: { botPort: 8800, sourcesPort: 8801 } })
    const before = readFileSync(join(root, 'fleet.json'), 'utf8')
    const result = await adoptServer(root, {
      name: 'adopted',
      tokenEnv: writeTokenEnv(),
      repo: 'example/adopted',
      dryRun: true,
      fetchImpl: adoptFetch(adoptFixture()),
    })
    assert.equal(result.dryRun, true)
    assert.deepEqual(result.ports, [8802, 8803])
    assert.equal(result.files.preset, 'would write')
    assert.equal(result.files.botEnv, 'would write')
    assert.equal(existsSync(join(root, 'servers', 'adopted')), false)
    assert.equal(readFileSync(join(root, 'fleet.json'), 'utf8'), before)
  })

  test('force keeps existing env templates, validates collisions, and rejects duplicates without force', async () => {
    const root = fleetRoot({})
    const fixture = adoptFixture()
    const first = await adoptServer(root, {
      name: 'adopted',
      tokenEnv: writeTokenEnv(),
      repo: 'example/adopted',
      fetchImpl: adoptFetch(fixture),
    })
    const server = loadFleet(root, { root }).servers[0]
    const envBefore = readFileSync(server.botEnv, 'utf8')
    const sourcesBefore = readFileSync(server.sourcesConfig, 'utf8')
    await assert.rejects(
      adoptServer(root, {
        name: 'adopted',
        tokenEnv: writeTokenEnv(),
        repo: 'example/adopted',
        fetchImpl: adoptFetch(fixture),
      }),
      /already in fleet\.json/,
    )
    fixture.guild.description = 'Updated description for a forced re-adoption of the fixture server.'
    const second = await adoptServer(root, {
      name: 'adopted',
      tokenEnv: writeTokenEnv(),
      repo: 'example/adopted',
      force: true,
      fetchImpl: adoptFetch(fixture),
    })
    assert.deepEqual(second.ports, first.ports)
    assert.equal(second.files.botEnv, 'kept existing')
    assert.equal(second.files.sourcesEnv, 'kept existing')
    assert.equal(second.files.sourcesConfig, 'kept existing')
    assert.equal(readFileSync(server.botEnv, 'utf8'), envBefore)
    assert.equal(readFileSync(server.sourcesConfig, 'utf8'), sourcesBefore)
    const preset = JSON.parse(readFileSync(join(server.presetDir, 'preset.json'), 'utf8'))
    assert.match(preset.description, /forced re-adoption/)
  })
})

describe('fleet lifecycle', () => {
  test('plan is read-only and reports masked env presence, port availability, and recreate reasons', async () => {
    const { root, fleet, server } = validServer(fleetRoot({}))
    const docker = fakeDocker(
      'case "$*" in *" ps "*) echo cid123 ;; *"inspect "*) echo "guildmoot-bot:old|hash|true" ;; *) exit 0 ;; esac',
    )
    const before = readFileSync(join(root, 'fleet.json'), 'utf8')
    const plan = await planFleet(fleet, 'alpha', {
      docker,
      portFree: async (port) => port === server.botPort,
    })
    assert.equal(plan.servers.length, 1)
    const entry = plan.servers[0]
    assert.equal(entry.files.preset, true)
    assert.equal(entry.files.sourcesConfig, true)
    assert.equal(entry.env.bot.DISCORD_TOKEN, true)
    assert.equal(entry.env.bot.SOURCES_ADMIN_TOKEN, true)
    assert.equal(entry.ports.bot.available, true)
    assert.equal(entry.ports.sources.available, false)
    assert.equal(entry.containers.bot.status, 'present')
    assert.equal(entry.containers.bot.running, true)
    assert.equal(entry.wouldRecreate, true)
    assert.match(entry.imageTag, /^guildmoot-/)
    const text = JSON.stringify(plan)
    const botEnv = readFileSync(server.botEnv, 'utf8')
    for (const value of Object.values(parseEnv(botEnv))) {
      if (value.length >= 8) assert.equal(text.includes(value), false)
    }
    assert.equal(readFileSync(join(root, 'fleet.json'), 'utf8'), before)
  })

  test('plan degrades cleanly when docker is unavailable', async () => {
    const { fleet } = validServer(fleetRoot({}))
    const plan = await planFleet(fleet, 'all', {
      docker: join(tmpdir(), 'definitely-not-a-docker-binary'),
      portFree: async () => true,
    })
    assert.equal(plan.servers[0].containers.bot.status, 'unknown')
    assert.equal(plan.servers[0].wouldRecreate, null)
    assert.ok(plan.servers[0].reasons.includes('docker is unavailable'))
  })

  test('rotate-tokens regenerates paired tokens atomically while preserving other keys', () => {
    const { fleet, server } = validServer(fleetRoot({}))
    const beforeBot = parseEnv(readFileSync(server.botEnv, 'utf8'))
    const beforeSources = parseEnv(readFileSync(server.sourcesEnv, 'utf8'))
    const result = rotateTokens(server)
    assert.deepEqual(result.changed, ['ANNOUNCE_TOKEN', 'SOURCES_ADMIN_TOKEN', 'ADMIN_TOKEN'])
    const bot = parseEnv(readFileSync(server.botEnv, 'utf8'))
    const sources = parseEnv(readFileSync(server.sourcesEnv, 'utf8'))
    assert.notEqual(bot.ANNOUNCE_TOKEN, beforeBot.ANNOUNCE_TOKEN)
    assert.notEqual(bot.SOURCES_ADMIN_TOKEN, beforeBot.SOURCES_ADMIN_TOKEN)
    assert.equal(bot.ANNOUNCE_TOKEN, sources.ANNOUNCE_TOKEN)
    assert.equal(bot.SOURCES_ADMIN_TOKEN, sources.ADMIN_TOKEN)
    assert.equal(bot.DISCORD_TOKEN, beforeBot.DISCORD_TOKEN)
    assert.equal(bot.LOG_LEVEL, beforeBot.LOG_LEVEL)
    assert.equal(sources.GITHUB_TOKEN, beforeSources.GITHUB_TOKEN)
    assert.equal(statSync(server.botEnv).mode & 0o777, 0o600)
    assert.equal(statSync(server.sourcesEnv).mode & 0o777, 0o600)
    assert.equal(JSON.stringify(result).includes(bot.ANNOUNCE_TOKEN), false)
    assert.equal(JSON.stringify(result).includes(bot.SOURCES_ADMIN_TOKEN), false)
    const cli = spawnSync(process.execPath, [cliPath, '--root', server.root, 'rotate-tokens', 'alpha'], {
      cwd: kitRoot,
      encoding: 'utf8',
    })
    assert.equal(cli.status, 0, cli.stderr)
    assert.match(cli.stdout, /rotated tokens/)
    const afterBot = parseEnv(readFileSync(server.botEnv, 'utf8'))
    assert.equal(cli.stdout.includes(afterBot.ANNOUNCE_TOKEN), false)
    assert.equal(cli.stdout.includes(afterBot.SOURCES_ADMIN_TOKEN), false)
    assert.equal(afterBot.ANNOUNCE_TOKEN, parseEnv(readFileSync(server.sourcesEnv, 'utf8')).ANNOUNCE_TOKEN)
  })

  test('setup and doctor refuse to run while the bot container is running unless forced', () => {
    const { fleet, server } = validServer(fleetRoot({}))
    const tag = 'test-tag'
    const running = fakeDocker('echo cid123')
    assert.match(guardOneOffRun(server, 'setup', tag, { docker: running }) ?? '', /refusing setup/)
    assert.match(guardOneOffRun(server, 'doctor', tag, { docker: running }) ?? '', /refusing doctor/)
    assert.equal(guardOneOffRun(server, 'setup', tag, { docker: running, force: true }), undefined)
    const stopped = fakeDocker('exit 0')
    assert.equal(guardOneOffRun(server, 'setup', tag, { docker: stopped }), undefined)
    assert.equal(guardOneOffRun(server, 'apply', tag, { docker: running }), undefined)
    assert.equal(fleet.servers.length, 1)
  })

  test('rm requires --yes, archives config/data/backups, and keeps secrets until --purge-secrets', () => {
    const root = fleetRoot({})
    newServer(root, {
      name: 'alpha',
      repo: 'example/alpha',
      guildId: ADOPT_GUILD_ID,
      ownerId: OWNER_ID,
      ports: '8900,8901',
    })
    const server = loadFleet(root, { root }).servers[0]
    mkdirSync(join(server.dataDir, 'bot'), { recursive: true })
    mkdirSync(server.backupDir, { recursive: true })
    writeFileSync(join(server.dataDir, 'bot', 'guildmoot.sqlite'), 'synthetic-bot-db')
    writeFileSync(join(server.backupDir, 'latest.sqlite'), 'synthetic-backup')
    const log = join(root, 'docker.log')
    const docker = fakeDocker(`echo "$@" >> ${JSON.stringify(log)}\nexit 0`)
    assert.throws(() => removeServer(root, 'alpha', {}), /requires --yes/)
    assert.throws(() => removeServer(root, 'alpha', { yes: true, purgeSecrets: true }), /requires --purge/)
    const result = removeServer(root, 'alpha', { yes: true, purge: true, docker })
    assert.equal(result.entryRemoved, true)
    assert.equal(result.secretsRemoved, false)
    assert.equal(existsSync(server.botEnv), true)
    assert.equal(existsSync(server.sourcesEnv), true)
    assert.equal(existsSync(server.presetDir), false)
    assert.equal(existsSync(server.dataDir), false)
    assert.equal(existsSync(server.backupDir), false)
    assert.ok(result.archivePath && existsSync(result.archivePath))
    assert.match(readFileSync(log, 'utf8'), /exec -T bot bun run backup/)
    assert.match(readFileSync(log, 'utf8'), /exec -T sources bun run backup/)
    const listing = spawnSync('tar', ['-tzf', result.archivePath], { encoding: 'utf8' })
    assert.equal(listing.status, 0, listing.stderr)
    assert.match(listing.stdout, /servers\/alpha\/preset\/preset\.json/)
    assert.match(listing.stdout, /data\/alpha\/bot\/guildmoot\.sqlite/)
    assert.match(listing.stdout, /backups\/alpha\/latest\.sqlite/)
    assert.equal(listing.stdout.includes('bot.env'), false)
    assert.equal(Object.keys(JSON.parse(readFileSync(join(root, 'fleet.json'), 'utf8')).servers).length, 0)
  })

  test('rm --purge refuses when backup fails and removes env only with --purge-secrets', () => {
    const root = fleetRoot({})
    newServer(root, {
      name: 'alpha',
      repo: 'example/alpha',
      guildId: ADOPT_GUILD_ID,
      ownerId: OWNER_ID,
      ports: '8900,8901',
    })
    const failing = fakeDocker('exit 1')
    assert.throws(() => removeServer(root, 'alpha', { yes: true, purge: true, docker: failing }), /refusing to purge/)
    assert.equal(loadFleet(root, { root }).servers.length, 1)
    const succeeding = fakeDocker('exit 0')
    const removed = removeServer(root, 'alpha', {
      yes: true,
      purge: true,
      purgeSecrets: true,
      docker: succeeding,
    })
    assert.equal(removed.secretsRemoved, true)
    const server = { serverDir: join(root, 'servers', 'alpha'), botEnv: join(root, 'servers', 'alpha', 'bot.env') }
    assert.equal(existsSync(server.serverDir), false)
    assert.equal(existsSync(server.botEnv), false)
  })
})

describe('fleet deeper validation', () => {
  test('scopes path and secret checks to selected servers', () => {
    const root = fleetRoot({})
    validServer(root, { name: 'alpha', ports: '8900,8901' })
    const { server: beta } = validServer(root, { name: 'beta', ports: '8902,8903' })
    rmSync(beta.presetDir, { recursive: true, force: true })
    writeFileSync(beta.botEnv, 'BROKEN=1\n')
    const fleet = loadFleet(root, { root })
    const alpha = fleet.servers.find((entry) => entry.name === 'alpha')
    const selected = validateServer(alpha, { requireSecrets: true })
    assert.deepEqual(selected.errors, [])
    const cli = spawnSync(
      process.execPath,
      [cliPath, '--root', root, 'validate', 'alpha', '--require-secrets', '--json'],
      { cwd: kitRoot, encoding: 'utf8' },
    )
    assert.equal(cli.status, 0, cli.stderr)
    const output = JSON.parse(cli.stdout)
    assert.equal(output.ok, true)
    assert.equal(output.servers.length, 1)
    assert.equal(output.servers[0].name, 'alpha')
    assert.equal(output.totals.errors, 0)
  })

  test('reports malformed preset, reference, and sources problems without throwing', () => {
    const root = fleetRoot({})
    const { server } = validServer(root)
    const presetPath = join(server.presetDir, 'preset.json')
    const preset = JSON.parse(readFileSync(presetPath, 'utf8'))
    preset.reference = 'reference.json'
    writeFileSync(presetPath, JSON.stringify(preset))
    const missingReference = validateServer(server)
    assert.ok(missingReference.errors.some((error) => error.includes('reference')))
    writeFileSync(
      join(server.presetDir, 'reference.json'),
      JSON.stringify({ name: 'Guide', entries: [{ id: 'start', title: 'Start', category: 'Docs' }] }),
    )
    assert.equal(
      validateServer(server).errors.some((error) => error.includes('reference')),
      false,
    )
    writeFileSync(join(server.presetDir, 'reference.json'), JSON.stringify({ name: '', entries: [] }))
    const invalidReference = validateServer(server)
    assert.ok(invalidReference.errors.some((error) => error.includes('reference.name')))
    assert.ok(invalidReference.errors.some((error) => error.includes('reference.entries')))
    writeFileSync(presetPath, '{ not json')
    const malformed = validateServer(server)
    assert.ok(malformed.errors.some((error) => error.includes('preset.json is not valid JSON')))
  })

  test('validates sources.json types, fields, cron, timezone, duplicates, and channel keys', () => {
    const config = {
      schemaVersion: 2,
      bot: { tokenEnv: 'ANNOUNCE_TOKEN', defaultChannelKey: 'missing-channel' },
      http: { port: 8797 },
      sources: [
        { id: 'dup', type: 'github', repo: 'bad repo', events: ['push'], channelKey: 'missing-channel' },
        { id: 'dup', type: 'webhook', path: '/sync', tokenEnv: 'MISSING_ENV' },
        { id: 'bad-type', type: 'carrier-pigeon' },
      ],
      digests: [
        {
          id: 'dup',
          title: '',
          channelKey: 'missing-channel',
          intervalHours: 2,
          windowHours: 999,
          cron: '99 * * * *',
          timezone: 'Mars/Olympus',
          sources: ['ghost'],
        },
      ],
    }
    const { problems } = validateSourcesConfig(config, {
      channelKeys: new Set(['announcements']),
      env: {},
      envAvailable: true,
    })
    const joined = problems.join('\n')
    assert.match(joined, /schemaVersion must be 1/)
    assert.match(joined, /bot\.defaultChannelKey references unknown channel key/)
    assert.match(joined, /sources\[0\]\.repo must look like owner\/name/)
    assert.match(joined, /sources\[0\]\.events contains "push"/)
    assert.match(joined, /duplicates "dup"/)
    assert.match(joined, /path duplicates "\/sync"/)
    assert.match(joined, /tokenEnv "MISSING_ENV" is empty/)
    assert.match(joined, /type must be rss, github, x, webhook, hive, github-ci, or github-webhook/)
    assert.match(joined, /title must be 1-100 characters/)
    assert.match(joined, /windowHours/)
    assert.match(joined, /cron/)
    assert.match(joined, /unknown timezone "Mars\/Olympus"/)
    assert.match(joined, /references unknown source "ghost"/)
    assert.match(joined, /posts to unknown channel key "missing-channel"/)
    assert.equal(validateCronExpression('*/15 * * * *'), undefined)
    assert.match(validateCronExpression('61 * * * *'), /outside/)
  })

  test('missing env files are warnings by default and errors under require-secrets', () => {
    const root = fleetRoot({})
    const { server } = validServer(root)
    rmSync(server.botEnv, { force: true })
    rmSync(server.sourcesEnv, { force: true })
    const normal = validateServer(server)
    assert.equal(
      normal.errors.some((error) => error.includes('missing env file')),
      false,
    )
    assert.ok(normal.warnings.some((warning) => warning.includes('missing env file')))
    const strict = validateServer(server, { requireSecrets: true })
    assert.ok(strict.errors.some((error) => error.includes('missing env file')))
  })

  test('fleet apply validates first and aborts before docker on errors', () => {
    const root = fleetRoot({})
    const { server } = validServer(root)
    writeFileSync(join(server.presetDir, 'preset.json'), '{ broken')
    const cli = spawnSync(process.execPath, [cliPath, '--root', root, 'apply', 'alpha'], {
      cwd: kitRoot,
      encoding: 'utf8',
    })
    assert.notEqual(cli.status, 0)
    assert.match(cli.stderr, /apply aborted: validation failed/)
    assert.match(cli.stderr, /preset\.json is not valid JSON/)
  })
})

describe('fleet upgrade', () => {
  test('writes provenance on new and applies clean upstream changes on upgrade', () => {
    const root = fleetRoot({})
    const upstream = mkdtempSync(join(tmpdir(), 'guildmoot-upstream-'))
    cpSync(presetDir, upstream, { recursive: true })
    newServer(root, { name: 'alpha', preset: upstream, displayName: 'Alpha Project' })
    const localPreset = join(root, 'servers/alpha/preset')
    assert.ok(existsSync(join(localPreset, '.guildmoot-source.json')))
    writeFileSync(join(localPreset, 'copy/welcome.md'), '# Local welcome\n\nLocal edit.\n')
    writeFileSync(join(upstream, 'copy/new-guide.md'), '# New guide\n\nUpstream addition.\n')

    const cli = spawnSync(
      process.execPath,
      [cliPath, '--root', root, 'upgrade', 'alpha', '--source', upstream, '--apply', '--json'],
      { cwd: kitRoot, encoding: 'utf8' },
    )
    assert.equal(cli.status, 0, cli.stderr)
    const output = JSON.parse(cli.stdout)
    assert.equal(output.ok, true)
    assert.equal(output.servers[0].applied, true)
    assert.ok(output.servers[0].changes.some((change) => change.path === 'copy/new-guide.md'))
    assert.equal(readFileSync(join(localPreset, 'copy/new-guide.md'), 'utf8'), '# New guide\n\nUpstream addition.\n')
    assert.equal(readFileSync(join(localPreset, 'copy/welcome.md'), 'utf8'), '# Local welcome\n\nLocal edit.\n')
    assert.equal(JSON.parse(readFileSync(join(localPreset, 'preset.json'), 'utf8')).id, 'alpha')
    rmSync(upstream, { recursive: true, force: true })
  })
})
