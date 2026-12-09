import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scanText } from '../scripts/lib/privacy.mjs'

const invite = ['discord', 'gg'].join('.') + '/' + 'abc123'
const snowflake = '1'.repeat(18)
const token = ['Bot', 'x'.repeat(32)].join(' ')
const denyTerm = ['Acme', 'Corp'].join(' ')

test('detects a Discord invite without leaking the code', () => {
  const findings = scanText(`join here: ${invite}`)
  assert.equal(findings.length, 1)
  assert.equal(findings[0].kind, 'discord-invite')
  assert.ok(!findings[0].preview.includes('abc123'))
})

test('detects Discord snowflakes', () => {
  const findings = scanText(`channel ${snowflake}`)
  assert.equal(findings.length, 1)
  assert.equal(findings[0].kind, 'discord-snowflake')
})

test('detects bot tokens', () => {
  const findings = scanText(token)
  assert.equal(findings.length, 1)
  assert.equal(findings[0].kind, 'bot-token')
  assert.ok(!findings[0].preview.includes('x'.repeat(32)))
})

test('detects populated secret assignments', () => {
  const line = ['DISCORD', 'TOKEN'].join('_') + '=' + 'abc123'
  const findings = scanText(line)
  assert.equal(findings.length, 1)
  assert.equal(findings[0].kind, 'secret-assignment')
})

test('does not flag empty env placeholders', () => {
  assert.deepEqual(scanText('DISCORD_TOKEN=\nANNOUNCE_TOKEN='), [])
})

test('supports a case-insensitive denylist', () => {
  const findings = scanText(`This mentions ${denyTerm} by accident.`, { denylist: [denyTerm.toLowerCase()] })
  assert.equal(findings.length, 1)
  assert.equal(findings[0].kind, 'denylisted-term')
})

test('leaves ordinary documentation alone', () => {
  const clean = [
    'Discord IDs are 17-20 digits.',
    'Use the invite format discord.gg/<code> without a real code.',
    'A token is read from the environment, never committed.',
    'Never share a seed phrase or private key.',
  ].join('\n')
  assert.deepEqual(scanText(clean), [])
})

test('reports line and column positions', () => {
  const findings = scanText(`line one\nline two\n${snowflake}`)
  assert.equal(findings[0].line, 3)
  assert.equal(findings[0].column, 1)
})
