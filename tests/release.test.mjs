import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  checkDocsVersions,
  checkRelease,
  compareSemver,
  parseChangelog,
  parseSemver,
  RELEASE_POLICY,
  validateChangelog,
} from '../scripts/lib/release.mjs'

function withTempDir(fn) {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-release-'))
  try {
    return fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

const validChangelog = `# Changelog

## Unreleased

- Pending notes.

## 1.2.3 — 2026-06-01

- Current release.

## 1.2.2 — 2026-05-01

- Previous release.
`

function setupRoot(root, { rootVersion = '1.2.3', referenceVersion = '0.5.0', sourcesVersion = '2.0.0' } = {}) {
  write(root, 'package.json', JSON.stringify({ name: 'guildmoot', version: rootVersion }, null, 2))
  write(
    root,
    'reference/package.json',
    JSON.stringify({ name: 'guildmoot-reference', version: referenceVersion }, null, 2),
  )
  write(root, 'sources/package.json', JSON.stringify({ name: 'guildmoot-sources', version: sourcesVersion }, null, 2))
  write(root, 'CHANGELOG.md', validChangelog)
  write(root, 'README.md', '# Guildmoot\n\nCurrent version: 1.2.3\n')
  write(root, 'docs/guide.md', 'Guildmoot kit version v1.2.3 docs.\n')
  write(root, 'docs/subpackages.md', 'Reference: guildmoot-reference@0.5.0\nSources: guildmoot-sources version 2.0.0\n')
  write(root, 'templates/notes.txt', 'template mention only\n')
  write(root, 'presets/README.md', 'Preset docs without a version mention.\n')
}

test('parseSemver and compareSemver order versions', () => {
  assert.deepEqual(parseSemver('v1.2.3'), [1, 2, 3])
  assert.deepEqual(parseSemver('1.2.3-beta.1'), [1, 2, 3])
  assert.equal(parseSemver('1.2'), null)
  assert.equal(parseSemver('latest'), null)
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0)
  assert.equal(compareSemver('1.2.3', '1.2.4'), -1)
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1)
  assert.equal(compareSemver('invalid', '1.0.0'), 0)
})

test('parseChangelog splits sections with trimmed bodies', () => {
  const sections = parseChangelog(validChangelog)
  assert.deepEqual(
    sections.map((section) => section.title),
    ['Unreleased', '1.2.3 — 2026-06-01', '1.2.2 — 2026-05-01'],
  )
  assert.equal(sections[0].body, '- Pending notes.')
  assert.equal(sections[1].body, '- Current release.')
})

test('validateChangelog accepts a compliant changelog', () => {
  const result = validateChangelog(validChangelog, '1.2.3')
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.releases, [
    { version: '1.2.3', date: '2026-06-01' },
    { version: '1.2.2', date: '2026-05-01' },
  ])
})

test('validateChangelog reports policy violations', () => {
  const errorsFor = (text, version = '1.2.3') => validateChangelog(text, version).errors.join('\n')

  assert.match(errorsFor(''), /no version sections found/)
  assert.match(
    errorsFor('## 1.2.3 — 2026-06-01\n\n- notes\n\n## Unreleased\n\n- pending\n'),
    /Unreleased must be the first section/,
  )
  assert.match(
    errorsFor('## Unreleased\n\n- a\n\n## Unreleased\n\n- b\n\n## 1.2.3 — 2026-06-01\n\n- n\n'),
    /duplicate Unreleased section/,
  )
  assert.match(errorsFor('## Unreleased\n\n## 1.2.3 — 2026-06-01\n\n- n\n'), /Unreleased section is empty/)
  assert.match(errorsFor('## 1.2.3\n\n- n\n'), /must include a date/)
  assert.match(errorsFor('## 1.2.3 — 2026-02-30\n\n- n\n'), /invalid date/)
  assert.match(
    errorsFor('## 1.2.3 — 2026-06-01\n\n- n\n\n## 1.2.3 — 2026-05-01\n\n- n\n'),
    /duplicate release section 1.2.3/,
  )
  assert.match(errorsFor('## 1.2.3 — 2026-06-01\n\n'), /release 1.2.3 section is empty/)
  assert.match(
    errorsFor('## 1.2.3 — 2026-06-01\n\n- n\n\n## 1.2.4 — 2026-06-02\n\n- n\n'),
    /must be in descending order/,
  )
  assert.match(errorsFor('## Release notes\n\n- n\n'), /invalid section heading/)
  assert.match(errorsFor('## 1.2.3 — 2026-06-01\n\n- n\n', '2.0.0'), /package version 2\.0\.0 has no release section/)
  assert.match(
    errorsFor('## 1.2.3 — 2026-06-01\n\n- n\n\n## 1.2.2 — 2026-05-01\n\n- n\n', '1.2.2'),
    /latest release section 1\.2\.3 does not match package version 1\.2\.2/,
  )
})

test('checkDocsVersions validates root, badge, and independent package mentions', () => {
  withTempDir((root) => {
    setupRoot(root)
    const ok = checkDocsVersions(root, '1.2.3')
    assert.deepEqual(ok.errors, [])

    write(
      root,
      'README.md',
      ['version: 1.2.3', 'badge version-0.9.0-blue', 'guildmoot@1.2.2', 'kit version 1.2.3'].join('\n'),
    )
    write(root, 'docs/subpackages.md', 'guildmoot-reference@0.5.0\nguildmoot-sources version 1.0.0\n')
    const failed = checkDocsVersions(root, '1.2.3')
    assert.equal(failed.errors.length, 3)
    assert.ok(
      failed.errors.some((error) =>
        /README\.md:2: version mention 0\.9\.0 does not match root version 1\.2\.3/.test(error),
      ),
    )
    assert.ok(
      failed.errors.some((error) =>
        /README\.md:3: version mention 1\.2\.2 does not match guildmoot version 1\.2\.3/.test(error),
      ),
    )
    assert.ok(
      failed.errors.some((error) =>
        /docs\/subpackages\.md:2: version mention 1\.0\.0 does not match guildmoot-sources version 2\.0\.0/.test(error),
      ),
    )
  })
})

test('checkDocsVersions follows overridden independent package policy', () => {
  withTempDir((root) => {
    setupRoot(root)
    write(root, 'README.md', 'version: 1.2.3\n')
    write(root, 'docs/subpackages.md', 'guildmoot-reference@0.5.0\nguildmoot-sources version 2.0.0\n')
    const errors = checkDocsVersions(root, '1.2.3', { independent: [] }).errors
    assert.ok(
      errors.some((error) => error.includes('version mention 2.0.0 does not match guildmoot-sources version 1.2.3')),
    )
  })
})

test('checkRelease passes with independent reference and sources versions', () => {
  withTempDir((root) => {
    setupRoot(root)
    const report = checkRelease(root)
    assert.equal(report.ok, true, report.errors.join('\n'))
    assert.deepEqual(report.errors, [])
    assert.deepEqual(report.warnings, [])
    assert.deepEqual(report.versions, {
      root: '1.2.3',
      reference: '0.5.0',
      sources: '2.0.0',
    })
    assert.equal(report.rootVersion, '1.2.3')
    assert.deepEqual(report.policy.independent, RELEASE_POLICY.independent)
  })
})

test('checkRelease rejects mismatched non-independent packages', () => {
  withTempDir((root) => {
    setupRoot(root, { referenceVersion: '0.4.0' })
    const report = checkRelease(root, { independent: [] })
    assert.equal(report.ok, false)
    assert.ok(
      report.errors.some((error) =>
        error.includes('reference/package.json: version 0.4.0 does not match root version 1.2.3'),
      ),
    )
    assert.ok(
      report.errors.some((error) =>
        error.includes('sources/package.json: version 2.0.0 does not match root version 1.2.3'),
      ),
    )
  })
})

test('checkRelease reports malformed packages, missing files, and warnings', () => {
  withTempDir((root) => {
    setupRoot(root)
    write(root, 'package.json', JSON.stringify({ name: 'guildmoot', version: 'nope' }))
    write(root, 'reference/package.json', '{ not json')
    write(root, 'sources/package.json', JSON.stringify({ version: '1.0' }))
    write(root, 'CHANGELOG.md', '## Unreleased\n\n- pending\n')

    const report = checkRelease(root)
    assert.equal(report.ok, false)
    const text = report.errors.join('\n')
    assert.match(text, /package\.json: invalid or missing semver version "nope"/)
    assert.match(text, /reference\/package\.json: invalid JSON/)
    assert.match(text, /sources\/package\.json: invalid or missing semver version "1\.0"/)
    assert.match(text, /CHANGELOG\.md: Unreleased section is empty|no released version section/)

    rmSync(join(root, 'sources'), { recursive: true, force: true })
    rmSync(join(root, 'package.json'))
    rmSync(join(root, 'CHANGELOG.md'))
    const missing = checkRelease(root)
    const missingText = missing.errors.join('\n')
    assert.match(missingText, /package\.json: cannot read/)
    assert.match(missingText, /CHANGELOG\.md: file not found/)
    assert.match(missingText, /reference\/package\.json: invalid JSON/)
    assert.ok(missing.warnings.some((warning) => warning.includes('sources/package.json: package not found')))
  })
})

test('checkRelease reports changelog and docs inconsistencies together', () => {
  withTempDir((root) => {
    setupRoot(root, { rootVersion: '1.3.0' })
    write(root, 'README.md', 'version: 1.2.3\n')
    const report = checkRelease(root)
    assert.equal(report.ok, false)
    const text = report.errors.join('\n')
    assert.match(text, /package version 1\.3\.0 has no release section/)
    assert.match(text, /README\.md:1: version mention 1\.2\.3 does not match root version 1\.3\.0/)
  })
})

function runCli(args) {
  return spawnSync(process.execPath, ['scripts/check-release.mjs', ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
  })
}

test('check-release CLI reports JSON and exit codes for pass and failure', () => {
  withTempDir((root) => {
    setupRoot(root)
    const passed = runCli(['--root', root, '--json'])
    assert.equal(passed.status, 0, passed.stderr)
    const report = JSON.parse(passed.stdout)
    assert.equal(report.ok, true)
    assert.equal(report.versions.root, '1.2.3')

    const human = runCli([`--root=${root}`])
    assert.equal(human.status, 0, human.stderr)
    assert.match(human.stdout, /Release check \(root 1\.2\.3;/)
    assert.match(human.stdout, /PASS  package versions, CHANGELOG policy, and docs version references are consistent/)
    assert.match(human.stdout, /Policy: independent = reference, sources/)

    write(root, 'CHANGELOG.md', '## 1.2.3 — 2026-06-01\n\n')
    const failed = runCli(['--root', root])
    assert.equal(failed.status, 1)
    assert.match(failed.stdout, /FAIL\s+\d+ release policy error\(s\)/)
    assert.match(failed.stdout, /error CHANGELOG\.md: release 1\.2\.3 section is empty/)

    write(root, 'CHANGELOG.md', validChangelog)
    const strict = runCli([`--root=${root}`, '--independent='])
    assert.equal(strict.status, 1)
    assert.match(strict.stdout, /Policy: independent = \(none\)/)
    assert.match(strict.stdout, /does not match root version 1\.2\.3/)

    const help = runCli(['--help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /Usage:/)
    assert.match(help.stdout, /--independent=reference,sources/)
  })
})
