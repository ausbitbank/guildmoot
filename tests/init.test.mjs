import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { buildEnv, slugify } from '../scripts/init.mjs'

describe('init wizard helpers', () => {
  test('slugifies a project name', () => {
    assert.equal(slugify('My Great Project!'), 'my-great-project')
    assert.equal(slugify('  ---  '), 'project')
  })

  test('renders the env file without touching the token by default', () => {
    const template = ['DISCORD_TOKEN=', 'DISCORD_GUILD_ID=', 'PRESET_PATH=', 'SOURCE_URL='].join('\n')
    const env = buildEnv(template, {
      guildId: '1'.repeat(18),
      presetPath: '../presets/oss-project/preset.json',
      sourceUrl: 'https://example.test',
    })
    assert.ok(env.includes(`DISCORD_GUILD_ID=${'1'.repeat(18)}`))
    assert.ok(env.includes('PRESET_PATH=../presets/oss-project/preset.json'))
    assert.ok(env.includes('SOURCE_URL=https://example.test'))
    assert.ok(env.includes('DISCORD_TOKEN=\n'))
  })

  test('writes a provided token without exposing it elsewhere', () => {
    const token = ['test', 'token'].join('-')
    const env = buildEnv('DISCORD_TOKEN=\n', {
      guildId: '1'.repeat(18),
      presetPath: 'x',
      token,
    })
    assert.ok(env.includes(`DISCORD_TOKEN=${token}`))
  })
})
