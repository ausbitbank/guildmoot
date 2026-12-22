import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  PLACEHOLDERS,
  PLACEHOLDER_KEYS,
  findPlaceholders,
  findPresetPlaceholders,
  normalizePlaceholderKey,
  normalizePlaceholderValues,
  parseBriefPlaceholders,
  parsePlaceholderAssignment,
  placeholderDefinition,
  substitutePlaceholders,
  substitutePlaceholdersDeep,
} from '../scripts/lib/placeholders.mjs'
import { validatePreset } from '../scripts/lib/validate.mjs'
import { copyPresetToLocal, resolveInitPlaceholders } from '../scripts/init.mjs'
import { checkLocalPresets, checkPresetDirectory } from '../scripts/check-placeholders.mjs'

function fixturePreset(id, copy = { welcome: 'copy/welcome.md', rules: 'copy/rules.md' }) {
  return {
    schemaVersion: 1,
    id,
    name: 'Synthetic Community',
    description: 'A synthetic fixture preset used by the placeholder tests.',
    risk: 'low',
    categories: [{ key: 'community', name: 'Community', purpose: 'General conversation and updates.' }],
    roles: [
      {
        key: 'moderator',
        name: 'Moderator',
        kind: 'staff',
        color: '#1f883d',
        staff: true,
        permissions: ['ManageMessages'],
      },
    ],
    channels: [
      {
        key: 'welcome',
        name: 'welcome',
        type: 'text',
        category: 'community',
        access: 'read-only',
        topic: 'Start here.',
      },
      {
        key: 'rules',
        name: 'rules',
        type: 'text',
        category: 'community',
        access: 'read-only',
        topic: 'Follow the rules.',
      },
      {
        key: 'role-menu',
        name: 'role-menu',
        type: 'text',
        category: 'community',
        access: 'read-only',
        topic: 'Pick roles.',
      },
      { key: 'general', name: 'general', type: 'text', category: 'community', access: 'open', topic: 'General chat.' },
    ],
    onboarding: { welcomeChannel: 'welcome', rulesChannel: 'rules', roleMenuChannel: 'role-menu' },
    automod: { enabled: false, rules: [] },
    copy,
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function writeFixtureRoot(
  root,
  { id = 'oss-project', welcome = '# Welcome\n\nHello.\n', rules = '# Rules\n\nBe kind.\n' } = {},
) {
  writeJson(join(root, 'package.json'), { name: 'fixture', version: '1.2.3' })
  const dir = join(root, 'presets', id)
  writeJson(join(dir, 'preset.json'), fixturePreset(id))
  mkdirSync(join(dir, 'copy'), { recursive: true })
  writeFileSync(join(dir, 'copy', 'welcome.md'), welcome)
  writeFileSync(join(dir, 'copy', 'rules.md'), rules)
  mkdirSync(join(root, 'reference'), { recursive: true })
  writeFileSync(
    join(root, 'reference', '.env.example'),
    'DISCORD_TOKEN=\nDISCORD_GUILD_ID=\nPRESET_PATH=\nSOURCE_URL=\n',
  )
  mkdirSync(join(root, 'sources'), { recursive: true })
  writeFileSync(join(root, 'sources', '.env.example'), 'ANNOUNCE_TOKEN=\n')
  writeFileSync(join(root, 'sources', 'sources.example.json'), '{}\n')
  return dir
}

test('canonical placeholder list defines unique keys and bracketed placeholders', () => {
  assert.deepEqual(PLACEHOLDER_KEYS, [
    'PROJECT',
    'SERVER',
    'CREATOR',
    'GAME / GROUP',
    'DOCS LINK',
    'SITE LINK',
    'STATUS LINK',
    'CODE LINK',
    'SUPPORT LINK',
    'RESPONSE TARGET',
    'TIMEZONE',
    'PLACEHOLDER',
  ])
  assert.equal(new Set(PLACEHOLDER_KEYS).size, PLACEHOLDERS.length)
  for (const entry of PLACEHOLDERS) {
    assert.equal(entry.placeholder, `[${entry.key}]`)
    assert.equal(placeholderDefinition(entry.key).placeholder, entry.placeholder)
  }
  assert.equal(normalizePlaceholderKey('docs link'), 'DOCS LINK')
  assert.equal(normalizePlaceholderKey('Docs_Link'), 'DOCS LINK')
  assert.throws(() => placeholderDefinition('NOPE'), /Unknown placeholder/)
})

test('placeholder substitution replaces known tokens and leaves unknown text', () => {
  assert.equal(
    substitutePlaceholders('Welcome to [PROJECT] ([TIMEZONE], [UNKNOWN]).', {
      PROJECT: 'Demo',
      'docs link': 'https://docs.example.test',
      TIMEZONE: 'UTC',
    }),
    'Welcome to Demo (UTC, [UNKNOWN]).',
  )
  assert.equal(substitutePlaceholders('[PROJECT]', {}), '[PROJECT]')
  assert.deepEqual(findPlaceholders('[PROJECT] [PROJECT] [CREATOR] [NOT REAL]'), ['PROJECT', 'CREATOR'])
  assert.deepEqual(
    normalizePlaceholderValues({
      project: 'Demo',
      DOCS_LINK: 'https://docs.example.test',
      docs: 'ignored',
    }),
    { PROJECT: 'Demo', 'DOCS LINK': 'https://docs.example.test' },
  )
  assert.deepEqual(parsePlaceholderAssignment('timezone=UTC'), { key: 'TIMEZONE', value: 'UTC' })
  assert.throws(() => parsePlaceholderAssignment('missing-equals'), /Invalid placeholder assignment/)
  assert.throws(() => parsePlaceholderAssignment('UNKNOWN=value'), /Unknown placeholder/)
})

test('brief parsing and deep substitution fill nested values', () => {
  const brief = [
    '# Project brief',
    '',
    '- PROJECT: Demo Community',
    'CREATOR: Alex',
    '[TIMEZONE]: UTC',
    'DOCS LINK: https://docs.example.test',
    '',
    'not an assignment',
  ].join('\n')
  assert.deepEqual(parseBriefPlaceholders(brief), {
    PROJECT: 'Demo Community',
    CREATOR: 'Alex',
    TIMEZONE: 'UTC',
    'DOCS LINK': 'https://docs.example.test',
  })
  const input = {
    name: '[PROJECT]',
    channels: [{ topic: 'Chat in [PROJECT] at [TIMEZONE]' }],
    copy: { welcome: 'copy/welcome.md' },
    count: 2,
  }
  const replaced = substitutePlaceholdersDeep(input, { PROJECT: 'Demo', TIMEZONE: 'UTC' })
  assert.deepEqual(replaced, {
    name: 'Demo',
    channels: [{ topic: 'Chat in Demo at UTC' }],
    copy: { welcome: 'copy/welcome.md' },
    count: 2,
  })
  assert.equal(input.name, '[PROJECT]')
})

test('findPresetPlaceholders scans preset strings and referenced copy', () => {
  const preset = {
    agent: { name: '[PROJECT]' },
    channels: [{ key: 'general', name: 'general', topic: '[TIMEZONE] / [PROJECT]' }],
    copy: { welcome: 'copy/welcome.md', missing: 'copy/missing.md' },
  }
  const files = {
    'copy/welcome.md': '# [PROJECT]\nHosted by [CREATOR] and [CREATOR].\n',
  }
  const found = findPresetPlaceholders(preset, (path) => files[path] ?? null)
  const signatures = found.map((entry) => `${entry.path}:${entry.key}:${entry.placeholder}`).sort()
  assert.deepEqual(signatures, [
    'agent.name:PROJECT:[PROJECT]',
    'channels[0].topic:PROJECT:[PROJECT]',
    'channels[0].topic:TIMEZONE:[TIMEZONE]',
    'copy/welcome.md:CREATOR:[CREATOR]',
    'copy/welcome.md:PROJECT:[PROJECT]',
  ])
})

test('validator warns on local placeholders and errors only in strict mode; shipped presets are exempt', () => {
  const preset = fixturePreset('local-demo')
  const files = {
    'copy/welcome.md': '# Welcome [PROJECT]\n\nHosted by [CREATOR].\n',
    'copy/rules.md': '# Rules\n\n[SUPPORT LINK]\n',
  }
  const readCopy = (path) => files[path] ?? null

  const local = validatePreset(preset, { readCopy })
  assert.deepEqual(local.errors, [])
  assert.ok(local.warnings.some((warning) => warning.includes('copy/welcome.md: unresolved placeholder [PROJECT]')))
  assert.ok(local.warnings.some((warning) => warning.includes('copy/rules.md: unresolved placeholder [SUPPORT LINK]')))

  const strictLocal = validatePreset(preset, { readCopy, strict: true })
  assert.deepEqual(strictLocal.warnings, [])
  assert.ok(strictLocal.errors.some((error) => error.includes('unresolved placeholder [PROJECT]')))
  assert.ok(strictLocal.errors.some((error) => error.includes('unresolved placeholder [SUPPORT LINK]')))

  const shipped = fixturePreset('oss-project')
  const shippedResult = validatePreset(shipped, { readCopy, strict: true })
  assert.deepEqual(shippedResult.errors, [])
  assert.deepEqual(shippedResult.warnings, [])
})

test('copyPresetToLocal fills PROJECT, --set, and --brief values and leaves others for check', () => {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-init-placeholders-'))
  try {
    const sourceDir = writeFixtureRoot(root, {
      welcome: '# [PROJECT]\n\nHosted by [CREATOR] at [TIMEZONE].\nSupport: [SUPPORT LINK]\n',
    })
    const briefPath = join(root, 'brief.md')
    writeFileSync(briefPath, 'CREATOR: Alex\nTIMEZONE: UTC\n')
    const resolved = resolveInitPlaceholders({
      name: 'Demo Community',
      preset: 'oss-project',
      json: { name: 'Demo Community' },
      root,
      brief: [briefPath],
      set: ['SUPPORT LINK=https://support.example.test'],
    })
    assert.deepEqual(resolved, {
      PROJECT: 'Demo Community',
      CREATOR: 'Alex',
      TIMEZONE: 'UTC',
      'SUPPORT LINK': 'https://support.example.test',
    })

    const result = copyPresetToLocal('oss-project', 'Demo Community', false, {
      root,
      brief: [briefPath],
      set: ['SUPPORT LINK=https://support.example.test'],
    })
    assert.equal(result, 'presets/local-demo-community/preset.json')
    const localDir = join(root, 'presets', 'local-demo-community')
    const localPreset = JSON.parse(readFileSync(join(localDir, 'preset.json'), 'utf8'))
    assert.equal(localPreset.id, 'local-demo-community')
    assert.equal(localPreset.name, 'Demo Community')
    const welcome = readFileSync(join(localDir, 'copy', 'welcome.md'), 'utf8')
    assert.equal(welcome, '# Demo Community\n\nHosted by Alex at UTC.\nSupport: https://support.example.test\n')
    assert.equal(checkPresetDirectory(localDir).unresolved.length, 0)

    const checked = checkLocalPresets([], { root })
    assert.equal(checked.failed.length, 0)
    assert.equal(checked.results.length, 1)

    // Unknown local presets in the source remain intact.
    assert.ok(existsSync(join(sourceDir, 'copy', 'welcome.md')))
    assert.match(readFileSync(join(sourceDir, 'copy', 'welcome.md'), 'utf8'), /\[PROJECT\]/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('local init --set/--brief flow works through the CLI and privacy scan is enforced', () => {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-init-cli-'))
  try {
    writeFixtureRoot(root, {
      welcome: '# [PROJECT]\n\nHosted by [CREATOR] at [TIMEZONE].\n',
    })
    const briefPath = join(root, 'brief.md')
    writeFileSync(briefPath, 'CREATOR: Alex\nTIMEZONE: UTC\n')
    const result = spawnSync(
      process.execPath,
      [
        'scripts/init.mjs',
        '--local',
        '--preset',
        'oss-project',
        '--name',
        'Demo Community',
        '--guild-id',
        '1'.repeat(18),
        '--brief',
        briefPath,
        '--yes',
        '--root',
        root,
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /Wrote reference\/\.env/)
    assert.match(result.stdout, /All known placeholders in the local preset are filled/)
    assert.ok(existsSync(join(root, 'presets', 'local-demo-community', 'preset.json')))
    assert.ok(existsSync(join(root, 'reference', '.env')))

    const bad = spawnSync(
      process.execPath,
      [
        'scripts/init.mjs',
        '--local',
        '--preset',
        'oss-project',
        '--name',
        'Second',
        '--guild-id',
        '1'.repeat(18),
        '--set',
        'not-an-assignment',
        '--force',
        '--yes',
        '--root',
        root,
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    )
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /Invalid placeholder assignment/)
    assert.equal(existsSync(join(root, 'presets', 'local-second')), false)

    const noLocal = spawnSync(
      process.execPath,
      [
        'scripts/init.mjs',
        '--preset',
        'oss-project',
        '--guild-id',
        '1'.repeat(18),
        '--set',
        'CREATOR=Alex',
        '--yes',
        '--force',
        '--root',
        root,
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    )
    assert.notEqual(noLocal.status, 0)
    assert.match(noLocal.stderr, /require --local/)

    const privacyRejected = mkdtempSync(join(tmpdir(), 'guildmoot-init-privacy-'))
    try {
      writeFixtureRoot(privacyRejected, {
        welcome: `# Welcome\n\nJoin ${['discord', 'gg'].join('.')}/not-a-real-code\n`,
      })
      assert.throws(
        () => copyPresetToLocal('oss-project', 'Private Demo', false, { root: privacyRejected }),
        /Privacy scan failed/,
      )
      assert.equal(existsSync(join(privacyRejected, 'presets', 'local-private-demo')), false)
    } finally {
      rmSync(privacyRejected, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-placeholders reports unresolved placeholders and passes resolved presets', () => {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-check-placeholders-'))
  try {
    const localDir = join(root, 'presets', 'local-demo')
    writeJson(join(localDir, 'preset.json'), fixturePreset('local-demo'))
    mkdirSync(join(localDir, 'copy'), { recursive: true })
    writeFileSync(join(localDir, 'copy', 'welcome.md'), '# Welcome [PROJECT]\n')
    writeFileSync(join(localDir, 'copy', 'rules.md'), '# Rules\n\nBe kind.\n')
    writeFileSync(join(localDir, 'copy', 'extra.md'), 'Contact [SUPPORT LINK]\n')

    const result = checkLocalPresets([], { root })
    assert.equal(result.failed.length, 1)
    const keys = result.failed[0].unresolved.map((entry) => `${entry.path}:${entry.key}`).sort()
    assert.deepEqual(keys, ['copy/extra.md:SUPPORT LINK', 'copy/welcome.md:PROJECT'])

    const cliFailed = spawnSync(process.execPath, ['scripts/check-placeholders.mjs', '--root', root], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(cliFailed.status, 1)
    assert.match(cliFailed.stdout, /FAIL\s+local-demo/)
    assert.match(cliFailed.stdout, /\[PROJECT\]/)

    writeFileSync(join(localDir, 'copy', 'welcome.md'), '# Welcome Demo\n')
    writeFileSync(join(localDir, 'copy', 'extra.md'), 'Contact https://support.example.test\n')
    const cliPassed = spawnSync(
      process.execPath,
      ['scripts/check-placeholders.mjs', 'presets/local-demo', '--root', root],
      { cwd: process.cwd(), encoding: 'utf8' },
    )
    assert.equal(cliPassed.status, 0, cliPassed.stderr)
    assert.match(cliPassed.stdout, /PASS\s+local-demo/)

    const noPresets = spawnSync(process.execPath, ['scripts/check-placeholders.mjs', '--root', join(root, 'empty')], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    assert.equal(noPresets.status, 0)
    assert.match(noPresets.stdout, /no local presets found/)

    assert.throws(() => checkPresetDirectory(join(root, 'does-not-exist')), /preset\.json not found/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
