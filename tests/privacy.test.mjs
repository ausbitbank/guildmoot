import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanDirectory, scanStaged, scanText } from '../scripts/lib/privacy.mjs'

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

test('allows only the published invite code', () => {
  const domain = ['discord', 'gg'].join('.')
  const published = `${domain}/QZtjCyJwaf`
  const other = `${domain}/${'abc123'}`
  assert.equal(scanText(`join ${published}`, { allowInvites: [published] }).length, 0)
  assert.equal(scanText(`join ${other}`, { allowInvites: [published] }).length, 1)
  assert.equal(
    scanText(`join ${domain.replace('.gg', '.com/invite')}/QZtjCyJwaf`, { allowInvites: [published] }).length,
    0,
  )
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

function withTempDir(prefix, fn) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  try {
    return fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function runPrivacyCli(args) {
  return spawnSync(process.execPath, ['scripts/privacy-check.mjs', ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
  })
}

test('scanDirectory scans files recursively with relative paths and stats', () => {
  withTempDir('guildmoot-privacy-dir-', (root) => {
    mkdirSync(join(root, 'sub'), { recursive: true })
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true })
    writeFileSync(join(root, 'clean.md'), 'Nothing private here.\n')
    writeFileSync(join(root, 'sub', 'leak.md'), `Invite ${invite}\nSnowflake ${snowflake}\nMention ${denyTerm}\n`)
    writeFileSync(join(root, 'sub', 'image.png'), invite)
    writeFileSync(join(root, 'node_modules', 'pkg', 'leak.md'), invite)
    writeFileSync(join(root, 'binary.dat'), Buffer.from([0, 1, 2, invite.length]))
    writeFileSync(join(root, '.env'), 'DISCORD_TOKEN=abc123\n')

    const findings = scanDirectory(root)
    assert.equal(findings.scanned, 2)
    assert.equal(findings.findings, findings)
    assert.ok(Array.isArray(findings.findings))
    const keys = findings.map((entry) => `${entry.file}:${entry.kind}`).sort()
    assert.deepEqual(keys, ['.env:secret-file', 'sub/leak.md:discord-invite', 'sub/leak.md:discord-snowflake'])
    const inviteFinding = findings.find((entry) => entry.kind === 'discord-invite')
    assert.equal(inviteFinding.file, 'sub/leak.md')
    assert.equal(inviteFinding.line, 1)
    assert.equal(inviteFinding.column, 8)
    assert.ok(!inviteFinding.preview.includes('abc123'))

    assert.deepEqual(
      scanDirectory(root, { isIgnored: () => true }).map((entry) => entry.file),
      ['sub/leak.md', 'sub/leak.md'],
    )
    assert.equal(scanDirectory(root, { isIgnored: () => false }).scanned, 2)
    assert.equal(scanDirectory(join(root, 'sub', 'leak.md')).length, 2)
    assert.equal(scanDirectory(root, { denylist: [denyTerm.toLowerCase()], isIgnored: () => false }).length, 4)
    assert.throws(() => scanDirectory(join(root, 'missing')), /Scan path not found/)
  })
})

test('scanDirectory honors allowInvites and explicit root paths', () => {
  withTempDir('guildmoot-privacy-root-', (root) => {
    const dir = join(root, 'presets', 'local-demo')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'copy.md'), `Join ${invite}\n`)
    const findings = scanDirectory(dir, { root, isIgnored: () => false })
    assert.equal(findings.length, 1)
    assert.equal(findings[0].file, 'presets/local-demo/copy.md')
    assert.equal(scanDirectory(dir, { root, allowInvites: [invite], isIgnored: () => false }).length, 0)
  })
})

test('scanStaged scans the git index rather than the working tree', () => {
  withTempDir('guildmoot-privacy-git-', (root) => {
    const git = (...args) => {
      const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      return result
    }
    git('init', '-q')
    writeFileSync(join(root, 'staged-leak.md'), `Staged ${snowflake}\n`)
    writeFileSync(join(root, 'clean.md'), 'Clean staged text.\n')
    writeFileSync(join(root, '.env'), 'DISCORD_TOKEN=abc123\n')
    git('add', 'staged-leak.md', 'clean.md')
    git('add', '-f', '.env')
    // Working tree edits that are not staged must not be picked up.
    writeFileSync(join(root, 'clean.md'), `Unstaged ${invite}\n`)

    const findings = scanStaged(root)
    assert.equal(findings.findings, findings)
    assert.equal(findings.scanned, 2)
    assert.deepEqual(findings.map((entry) => `${entry.file}:${entry.kind}`).sort(), [
      '.env:secret-file',
      'staged-leak.md:discord-snowflake',
    ])
    const denied = scanStaged(root, { denylist: ['clean staged'] })
    assert.equal(denied.length, 3)
    assert.ok(denied.some((entry) => entry.file === 'clean.md' && entry.kind === 'denylisted-term'))
    assert.throws(() => scanStaged(join(root, 'does-not-exist')), /git diff --cached failed/)

    // Stage clean content: the finding disappears.
    writeFileSync(join(root, 'staged-leak.md'), 'Now clean.\n')
    git('add', 'staged-leak.md')
    git('rm', '--cached', '-q', '.env')
    assert.equal(scanStaged(root).length, 0)
  })
})

test('privacy-check CLI scans explicit --path targets and reports findings', () => {
  withTempDir('guildmoot-privacy-cli-', (root) => {
    const target = join(root, 'presets', 'local-demo')
    mkdirSync(join(target, 'copy'), { recursive: true })
    writeFileSync(join(target, 'preset.json'), '{}\n')
    writeFileSync(join(target, 'copy', 'welcome.md'), `Join ${invite}\nMention ${denyTerm}\n`)

    const failed = runPrivacyCli([`--path=${target}`, '--deny=acme corp'])
    assert.equal(failed.status, 1, failed.stderr)
    assert.match(failed.stdout, /Denylist terms: 1/)
    assert.match(failed.stdout, /FAIL\s+2 finding\(s\) in 2 scanned file\(s\)/)
    assert.match(failed.stdout, /copy\/welcome\.md:1:6\s+discord-invite/)
    assert.match(failed.stdout, /copy\/welcome\.md:2:9\s+denylisted-term/)
    assert.ok(!failed.stdout.includes('abc123'))
    assert.ok(!failed.stdout.includes('Acme Corp'))

    const clean = runPrivacyCli(['--path', join(target, 'preset.json')])
    assert.equal(clean.status, 0, clean.stderr)
    assert.match(clean.stdout, /PASS\s+scanned 1 text file\(s\); no private material found/)

    const mixed = runPrivacyCli(['--path', target, '--path', join(target, 'preset.json')])
    assert.equal(mixed.status, 1)

    const missing = runPrivacyCli(['--path', join(root, 'missing')])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Scan path not found/)

    const unknown = runPrivacyCli(['--nope'])
    assert.equal(unknown.status, 1)
    assert.match(unknown.stderr, /Unknown option/)

    const missingValue = runPrivacyCli(['--path'])
    assert.equal(missingValue.status, 1)
    assert.match(missingValue.stderr, /--path requires a directory/)

    const help = runPrivacyCli(['--help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /--staged/)
  })
})
