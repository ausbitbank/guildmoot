import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validatePreset } from '../scripts/lib/validate.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const presetsDir = join(root, 'presets')

function presetDirs() {
  return readdirSync(presetsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

function loadPreset(name) {
  const dir = join(presetsDir, name)
  const preset = JSON.parse(readFileSync(join(dir, 'preset.json'), 'utf8'))
  const readCopy = (relativePath) => {
    try {
      const full = join(dir, relativePath)
      return statSync(full).isFile() ? readFileSync(full, 'utf8') : null
    } catch {
      return null
    }
  }
  return { dir, preset, readCopy }
}

test('every preset passes validation with no errors', () => {
  const dirs = presetDirs()
  assert.ok(dirs.length >= 5, 'expected at least five presets')
  for (const name of dirs) {
    const { preset, readCopy } = loadPreset(name)
    const { errors, warnings } = validatePreset(preset, { readCopy })
    assert.deepEqual(errors, [], `${name} has validation errors`)
    for (const warning of warnings) {
      assert.ok(warning.length > 0)
    }
  }
})

test('preset ids match their folder names', () => {
  for (const name of presetDirs()) {
    const { preset } = loadPreset(name)
    assert.equal(preset.id, name)
  }
})

test('every preset has welcome and rules copy', () => {
  for (const name of presetDirs()) {
    const { preset, readCopy } = loadPreset(name)
    for (const key of ['welcome', 'rules']) {
      assert.ok(preset.copy[key], `${name} is missing copy.${key}`)
      assert.ok(readCopy(preset.copy[key]).trim().length > 0, `${name} has empty ${key} copy`)
    }
  }
})

test('the JSON schema is parseable and documents the preset shape', () => {
  const schema = JSON.parse(readFileSync(join(root, 'schema', 'preset.schema.json'), 'utf8'))
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema')
  assert.ok(schema.$defs.automodRule)
  assert.ok(schema.required.includes('automod'))
})

function basePreset() {
  return JSON.parse(JSON.stringify(loadPreset('oss-project').preset))
}

test('rejects a timeout action on the Spam trigger', () => {
  const preset = basePreset()
  const rule = preset.automod.rules.find((item) => item.trigger === 'spam')
  rule.actions = ['block', 'timeout', 'alert']
  rule.timeoutSeconds = 600
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('timeout action on the Spam trigger')))
})

test('rejects block on a member profile rule', () => {
  const preset = basePreset()
  const rule = preset.automod.rules.find((item) => item.trigger === 'member-profile')
  rule.actions = ['block', 'alert']
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('block is not valid for member-profile')))
})

test('rejects blocking security vocabulary', () => {
  const preset = basePreset()
  const rule = preset.automod.rules.find((item) => item.key === 'security-vocabulary')
  rule.actions = ['block', 'alert']
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('security vocabulary must be alert-only')))
})

test('rejects a member channel without a member role', () => {
  const preset = basePreset()
  delete preset.channels.find((channel) => channel.access === 'member').memberRole
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('member channels require a known member role')))
})

test('rejects unknown categories and starters', () => {
  const preset = basePreset()
  preset.channels[0].category = 'nope'
  preset.channels[0].starters = ['missing-copy']
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('unknown category "nope"')))
  assert.ok(errors.some((error) => error.includes('unknown copy key "missing-copy"')))
})

test('rejects duplicate keys', () => {
  const preset = basePreset()
  preset.roles.push({ ...preset.roles[0] })
  preset.channels.push({ ...preset.channels[0] })
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('duplicate role key')))
  assert.ok(errors.some((error) => error.includes('duplicate channel key')))
})

test('rejects unsupported regex features', () => {
  const preset = basePreset()
  preset.automod.rules.find((rule) => rule.trigger === 'keyword').regexes = ['(?=free)nitro']
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('lookahead/lookbehind')))
})

test('accepts a welcome screen and native onboarding', () => {
  const preset = basePreset()
  preset.onboarding.welcomeScreen = {
    description: 'Start here.',
    channels: [{ channel: 'welcome', description: 'Start here', emoji: '👋' }],
  }
  preset.onboarding.nativeOnboarding = {
    enabled: true,
    promptTitle: 'What brings you here?',
    defaultChannels: ['welcome', 'rules', 'general', 'help', 'suggestions', 'showcase', 'introductions'],
    options: [{ title: 'Developer', roles: ['developer'], channels: ['devchat'] }],
  }
  const { errors } = validatePreset(preset)
  assert.deepEqual(errors, [])
})

test('rejects a welcome screen with an unknown channel', () => {
  const preset = basePreset()
  preset.onboarding.welcomeScreen = {
    description: 'Start here.',
    channels: [{ channel: 'nope', description: 'Missing' }],
  }
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('unknown channel "nope"')))
})

test('rejects native onboarding with fewer than seven default channels', () => {
  const preset = basePreset()
  preset.onboarding.nativeOnboarding = {
    enabled: true,
    promptTitle: 'What brings you here?',
    defaultChannels: ['welcome', 'rules'],
    options: [{ title: 'Developer' }],
  }
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('at least 7 default channels')))
})

test('rejects more than one member-profile rule', () => {
  const preset = basePreset()
  const profile = preset.automod.rules.find((rule) => rule.trigger === 'member-profile')
  preset.automod.rules.push({ ...profile, key: 'second-profile', name: 'Second profile' })
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('only one member-profile rule')))
})

test('requires a staff mod-log when AutoMod is enabled', () => {
  const preset = basePreset()
  preset.automod.enabled = true
  delete preset.automod.modlogChannel
  const { errors } = validatePreset(preset)
  assert.ok(errors.some((error) => error.includes('needs a mod-log channel')))
})

test('does not treat a URL fragment as a channel reference', () => {
  const preset = basePreset()
  const { warnings } = validatePreset(preset, {
    readCopy: (path) =>
      path.endsWith('welcome.md')
        ? 'Read https://example.com/project#readme and then #renamed-channel.'
        : 'Copy.',
  })
  assert.ok(warnings.some((warning) => warning.includes('#renamed-channel')))
  assert.ok(!warnings.some((warning) => warning.includes('#readme')))
})

test('warns when copy references a channel that no longer exists', () => {
  const preset = basePreset()
  const { warnings } = validatePreset(preset, {
    readCopy: (path) => (path.endsWith('welcome.md') ? 'Start in #renamed-channel.' : 'Copy.'),
  })
  assert.ok(warnings.some((warning) => warning.includes('references unknown channel "#renamed-channel"')))
})
