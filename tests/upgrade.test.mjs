import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  SIDECAR_NAME,
  applyUpgrade,
  buildSourceSidecar,
  createSourceSidecar,
  formatDiff,
  formatUpgradeReport,
  hashFiles,
  hashText,
  isLocalPresetDir,
  planUpgrade,
  readPresetFiles,
  readSourceSidecar,
  threeWayMergeJson,
  threeWayMergeText,
  writeSourceSidecar,
} from '../scripts/lib/upgrade.mjs'
import { copyPresetToLocal } from '../scripts/init.mjs'
import { parseArgs, run } from '../scripts/upgrade-preset.mjs'

const SIDECAR = '.guildmoot-source.json'

function fixturePreset(id = 'oss-project') {
  return {
    schemaVersion: 1,
    id,
    name: 'Synthetic Community',
    description: 'A synthetic fixture preset used by the upgrade tests.',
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
    copy: { welcome: 'copy/welcome.md', rules: 'copy/rules.md' },
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function writeSource(root, id = 'oss-project') {
  const dir = join(root, 'presets', id)
  writeJson(join(dir, 'preset.json'), fixturePreset(id))
  mkdirSync(join(dir, 'copy'), { recursive: true })
  writeFileSync(join(dir, 'copy', 'welcome.md'), '# Welcome\n\nWelcome to the community.\nRead the rules first.\n')
  writeFileSync(join(dir, 'copy', 'rules.md'), '# Rules\n\nBe kind.\n')
  writeFileSync(join(dir, 'notes.md'), 'Source notes line one.\nSource notes line two.\n')
  mkdirSync(join(dir, 'reference'), { recursive: true })
  writeFileSync(join(dir, 'reference', 'local-data.md'), 'Base reference note.\n')
  return dir
}

function setupRepo({ managed = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-upgrade-'))
  writeJson(join(root, 'package.json'), { name: 'fixture', version: '1.2.3' })
  const sourceDir = writeSource(root)
  const localDir = join(root, 'presets', 'local-demo')
  if (managed) {
    copyPresetToLocal('oss-project', 'Demo', false, { root })
  } else {
    mkdirSync(localDir, { recursive: true })
    writeJson(join(localDir, 'preset.json'), fixturePreset('local-demo'))
  }
  return { root, sourceDir, localDir }
}

function captureIo() {
  const io = {
    stdout: {
      text: '',
      write(chunk) {
        io.stdout.text += chunk
      },
    },
    stderr: {
      text: '',
      write(chunk) {
        io.stderr.text += chunk
      },
    },
  }
  return io
}

function cleanup(root) {
  rmSync(root, { recursive: true, force: true })
}

test('sidecar records provenance, hashes, and the base snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-sidecar-'))
  try {
    const sourceDir = writeSource(root)
    const localDir = join(root, 'presets', 'local-demo')
    mkdirSync(localDir, { recursive: true })
    const sidecar = createSourceSidecar(sourceDir, localDir, {
      sourcePreset: 'oss-project',
      sourcePath: 'presets/oss-project',
      sourceVersion: '1.2.3',
      localId: 'local-demo',
    })
    assert.equal(sidecar.schemaVersion, 1)
    assert.equal(sidecar.source, 'oss-project')
    assert.equal(sidecar.sourcePreset, 'oss-project')
    assert.equal(sidecar.sourcePath, 'presets/oss-project')
    assert.equal(sidecar.sourceVersion, '1.2.3')
    assert.equal(sidecar.localId, 'local-demo')
    assert.match(sidecar.hash, /^[0-9a-f]{64}$/)
    assert.equal(sidecar.hash, sidecar.sourceHash)
    assert.deepEqual(sidecar.files, hashFiles(sidecar.baseFiles))
    assert.equal(sidecar.files['preset.json'], hashText(sidecar.baseFiles['preset.json']))
    assert.ok(Object.hasOwn(sidecar.baseFiles, 'copy/welcome.md'))
    assert.ok(Object.hasOwn(sidecar.baseFiles, 'reference/local-data.md'))
    assert.ok(!Object.hasOwn(sidecar.baseFiles, SIDECAR))
    assert.deepEqual(readSourceSidecar(localDir), sidecar)
    assert.ok(isLocalPresetDir(localDir))
    assert.ok(!isLocalPresetDir(sourceDir))
    const stored = readJson(join(localDir, SIDECAR))
    assert.deepEqual(stored, sidecar)
  } finally {
    cleanup(root)
  }
})

test('readPresetFiles ignores env files, sidecars, and build directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-files-'))
  try {
    writeFileSync(join(root, '.env'), 'DISCORD_TOKEN=not-a-real-token\n')
    writeFileSync(join(root, '.env.local'), 'X=1\n')
    writeFileSync(join(root, SIDECAR), '{}\n')
    mkdirSync(join(root, 'node_modules'), { recursive: true })
    writeFileSync(join(root, 'node_modules', 'x.js'), 'x')
    mkdirSync(join(root, '.git'), { recursive: true })
    writeFileSync(join(root, '.git', 'HEAD'), 'x')
    writeFileSync(join(root, 'a.md'), 'A\n')
    const files = readPresetFiles(root)
    assert.deepEqual(Object.keys(files), ['a.md'])
    assert.equal(files['a.md'], 'A\n')
    assert.deepEqual(readPresetFiles(join(root, 'missing')), {})
  } finally {
    cleanup(root)
  }
})

test('three-way text merge combines non-overlapping edits and reports conflicts', () => {
  const base = 'one\ntwo\nthree\nfour\n'
  const local = 'one\nTWO\nthree\nfour\n'
  const upstream = 'one\ntwo\nthree\nFOUR\n'
  const merged = threeWayMergeText(base, local, upstream)
  assert.equal(merged.conflict, false)
  assert.equal(merged.content, 'one\nTWO\nthree\nFOUR\n')

  assert.equal(threeWayMergeText(base, base, upstream).content, upstream)
  assert.equal(threeWayMergeText(base, local, base).content, local)
  assert.equal(threeWayMergeText(base, local, local).content, local)

  const conflict = threeWayMergeText(base, 'one\nLOCAL\nthree\nfour\n', 'one\nUPSTREAM\nthree\nfour\n')
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.content, 'one\nLOCAL\nthree\nfour\n')
})

test('three-way JSON merge merges objects and keyed arrays but flags same-field conflicts', () => {
  const base = JSON.stringify(
    {
      name: 'Base',
      channels: [
        { key: 'general', topic: 'Base topic' },
        { key: 'help', topic: 'Help topic' },
      ],
    },
    null,
    2,
  )
  const local = JSON.stringify(
    {
      name: 'Base',
      channels: [
        { key: 'general', topic: 'Local topic' },
        { key: 'help', topic: 'Help topic' },
      ],
    },
    null,
    2,
  )
  const upstream = JSON.stringify(
    {
      name: 'Upstream',
      channels: [
        { key: 'general', topic: 'Base topic' },
        { key: 'help', topic: 'Help topic' },
        { key: 'new', topic: 'New topic' },
      ],
    },
    null,
    2,
  )
  const merged = threeWayMergeJson(base, local, upstream)
  assert.equal(merged.conflict, false)
  assert.deepEqual(merged.conflicts, [])
  const data = JSON.parse(merged.content)
  assert.equal(data.name, 'Upstream')
  assert.equal(data.channels.find((channel) => channel.key === 'general').topic, 'Local topic')
  assert.equal(data.channels.find((channel) => channel.key === 'new').topic, 'New topic')

  const conflictLocal = JSON.stringify({ name: 'Local', channels: [] }, null, 2)
  const conflictUpstream = JSON.stringify({ name: 'Upstream', channels: [] }, null, 2)
  const conflictBase = JSON.stringify({ name: 'Base', channels: [] }, null, 2)
  const conflict = threeWayMergeJson(conflictBase, conflictLocal, conflictUpstream)
  assert.equal(conflict.conflict, true)
  assert.equal(conflict.content, conflictLocal)
  assert.equal(conflict.conflicts[0].path, 'name')
})

test('planUpgrade reports no changes for an untouched local copy', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    const sidecar = readSourceSidecar(localDir)
    const plan = planUpgrade({ localDir, sourceDir, sidecar })
    assert.deepEqual(plan.changes, [])
    assert.deepEqual(plan.conflicts, [])
    assert.deepEqual(plan.validationErrors, [])
    assert.equal(plan.hasChanges, false)
    assert.match(formatUpgradeReport(plan, 'presets/local-demo'), /Up to date/)
  } finally {
    cleanup(root)
  }
})

test('planUpgrade merges local and upstream edits and applyUpgrade writes the result', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    const localPresetPath = join(localDir, 'preset.json')
    const localPreset = readJson(localPresetPath)
    localPreset.channels.find((channel) => channel.key === 'general').topic = 'Local general chat.'
    writeJson(localPresetPath, localPreset)
    writeFileSync(join(localDir, 'copy', 'welcome.md'), '# Welcome\n\nLOCAL welcome line.\nRead the rules first.\n')

    const sourcePresetPath = join(sourceDir, 'preset.json')
    const sourcePreset = readJson(sourcePresetPath)
    sourcePreset.description = 'An upstream description that is still long enough to validate.'
    sourcePreset.copy.announcement = 'copy/announcement.md'
    writeJson(sourcePresetPath, sourcePreset)
    writeFileSync(
      join(sourceDir, 'copy', 'welcome.md'),
      '# Welcome\n\nWelcome to the community.\nUPSTREAM rules line.\n',
    )
    writeFileSync(join(sourceDir, 'copy', 'announcement.md'), '# Announcement\n\nUpstream news.\n')

    const sidecarBefore = readSourceSidecar(localDir)
    const plan = planUpgrade({
      localDir,
      sourceDir,
      sidecar: sidecarBefore,
      sourceId: 'oss-project',
      sourceVersion: '1.2.3',
    })
    assert.deepEqual(plan.conflicts, [])
    assert.deepEqual(plan.validationErrors, [])
    const actions = Object.fromEntries(plan.changes.map((change) => [change.path, change.action]))
    assert.equal(actions['preset.json'], 'update')
    assert.equal(actions['copy/welcome.md'], 'update')
    assert.equal(actions['copy/announcement.md'], 'add')
    assert.equal(plan.mergedFiles['copy/welcome.md'], '# Welcome\n\nLOCAL welcome line.\nUPSTREAM rules line.\n')
    assert.match(plan.mergedFiles['preset.json'], /LOCAL|Local general chat/)
    assert.match(plan.mergedFiles['preset.json'], /upstream description/)

    const result = applyUpgrade(plan)
    assert.equal(result.applied, plan.changes.length)
    const mergedPreset = readJson(localPresetPath)
    assert.equal(mergedPreset.id, 'local-demo')
    assert.equal(mergedPreset.description, 'An upstream description that is still long enough to validate.')
    assert.equal(mergedPreset.channels.find((channel) => channel.key === 'general').topic, 'Local general chat.')
    assert.equal(mergedPreset.copy.announcement, 'copy/announcement.md')
    assert.equal(
      readFileSync(join(localDir, 'copy', 'welcome.md'), 'utf8'),
      '# Welcome\n\nLOCAL welcome line.\nUPSTREAM rules line.\n',
    )
    assert.equal(readFileSync(join(localDir, 'copy', 'announcement.md'), 'utf8'), '# Announcement\n\nUpstream news.\n')
    const sidecarAfter = readSourceSidecar(localDir)
    assert.deepEqual(sidecarAfter.baseFiles, readPresetFiles(sourceDir))
    assert.notDeepEqual(sidecarAfter.hash, sidecarBefore.hash)

    const again = planUpgrade({ localDir, sourceDir, sidecar: sidecarAfter })
    assert.deepEqual(again.changes, [])
    assert.deepEqual(again.conflicts, [])
    assert.deepEqual(again.validationErrors, [])
  } finally {
    cleanup(root)
  }
})

test('planUpgrade leaves conflicts unresolved and applyUpgrade refuses to write', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    const localPresetPath = join(localDir, 'preset.json')
    const localPreset = readJson(localPresetPath)
    localPreset.description = 'A local description that is long enough to pass validation.'
    writeJson(localPresetPath, localPreset)
    const sourcePresetPath = join(sourceDir, 'preset.json')
    const sourcePreset = readJson(sourcePresetPath)
    sourcePreset.description = 'An upstream description that conflicts with the local one.'
    writeJson(sourcePresetPath, sourcePreset)

    const localBefore = readFileSync(localPresetPath, 'utf8')
    const sidecarBefore = readFileSync(join(localDir, SIDECAR), 'utf8')
    const plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.equal(plan.conflicts.length, 1)
    assert.equal(plan.conflicts[0].path, 'preset.json')
    assert.match(plan.conflicts[0].message, /description/)
    assert.equal(plan.mergedFiles['preset.json'], localBefore)

    assert.throws(() => applyUpgrade(plan), /unresolved conflicts/)
    assert.equal(readFileSync(localPresetPath, 'utf8'), localBefore)
    assert.equal(readFileSync(join(localDir, SIDECAR), 'utf8'), sidecarBefore)
  } finally {
    cleanup(root)
  }
})

test('planUpgrade respects deletions and flags delete/modify conflicts', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    rmSync(join(localDir, 'notes.md'))
    let plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.deepEqual(plan.changes, [])
    assert.deepEqual(plan.conflicts, [])

    writeFileSync(join(sourceDir, 'notes.md'), 'Changed upstream note.\n')
    plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.equal(plan.conflicts.length, 1)
    assert.equal(plan.conflicts[0].path, 'notes.md')

    // Restore local notes from the base snapshot, then let upstream delete them untouched.
    writeFileSync(join(localDir, 'notes.md'), readSourceSidecar(localDir).baseFiles['notes.md'])
    rmSync(join(sourceDir, 'notes.md'))
    plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.deepEqual(plan.changes, [{ path: 'notes.md', action: 'delete' }])
    applyUpgrade(plan)
    assert.equal(existsSync(join(localDir, 'notes.md')), false)
  } finally {
    cleanup(root)
  }

  // Local edit + upstream delete conflicts against the original base snapshot.
  const second = setupRepo()
  try {
    writeFileSync(join(second.localDir, 'notes.md'), 'Local edit.\n')
    rmSync(join(second.sourceDir, 'notes.md'))
    const plan = planUpgrade({
      localDir: second.localDir,
      sourceDir: second.sourceDir,
      sidecar: readSourceSidecar(second.localDir),
    })
    assert.equal(plan.conflicts.length, 1)
    assert.equal(plan.conflicts[0].path, 'notes.md')
  } finally {
    cleanup(second.root)
  }
})

test('planUpgrade blocks invalid upstream results', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    const sourcePresetPath = join(sourceDir, 'preset.json')
    const sourcePreset = readJson(sourcePresetPath)
    sourcePreset.risk = 'extreme'
    writeJson(sourcePresetPath, sourcePreset)
    const plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.equal(plan.conflicts.length, 0)
    assert.ok(plan.validationErrors.some((error) => error.includes('risk')))
    assert.throws(() => applyUpgrade(plan), /Refusing to write invalid preset/)
    assert.equal(readJson(join(localDir, 'preset.json')).risk, 'low')
  } finally {
    cleanup(root)
  }
})

test('applyUpgrade never writes env, reference, or sources paths', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    const siblingReference = join(root, 'reference')
    mkdirSync(siblingReference, { recursive: true })
    writeFileSync(join(siblingReference, '.env'), 'DISCORD_TOKEN=keep-me\n')
    writeFileSync(join(localDir, '.env'), 'DISCORD_TOKEN=local-keep\n')
    const localRef = join(localDir, 'reference', 'local-data.md')
    writeFileSync(localRef, 'Local reference note.\n')

    writeFileSync(join(sourceDir, '.env'), 'DISCORD_TOKEN=upstream\n')
    writeFileSync(join(sourceDir, 'reference', 'local-data.md'), 'Upstream reference note.\n')
    mkdirSync(join(sourceDir, 'sources'), { recursive: true })
    writeFileSync(join(sourceDir, 'sources', 'sources.json'), '{}\n')
    writeFileSync(join(sourceDir, 'notes.md'), 'Upstream notes.\n')

    const plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.deepEqual(
      plan.changes.map((change) => change.path),
      ['notes.md'],
    )
    applyUpgrade(plan)
    assert.equal(readFileSync(join(localDir, '.env'), 'utf8'), 'DISCORD_TOKEN=local-keep\n')
    assert.equal(readFileSync(localRef, 'utf8'), 'Local reference note.\n')
    assert.equal(existsSync(join(localDir, 'sources')), false)
    assert.equal(readFileSync(join(siblingReference, '.env'), 'utf8'), 'DISCORD_TOKEN=keep-me\n')
  } finally {
    cleanup(root)
  }
})

test('applyUpgrade refuses to follow symlinks out of the local preset', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    const outside = join(root, 'outside')
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(localDir, 'linked'))
    mkdirSync(join(sourceDir, 'linked'), { recursive: true })
    writeFileSync(join(sourceDir, 'linked', 'new.md'), 'Escaped?\n')

    const plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.deepEqual(
      plan.changes.map((change) => change.path),
      ['linked/new.md'],
    )
    assert.throws(() => applyUpgrade(plan), /symlink/)
    assert.equal(existsSync(join(outside, 'new.md')), false)
  } finally {
    cleanup(root)
  }
})

test('planUpgrade falls back to sidecar hashes when base content is unavailable', () => {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-hashes-'))
  try {
    const sourceDir = writeSource(root)
    const localDir = join(root, 'presets', 'local-demo')
    mkdirSync(localDir, { recursive: true })
    const baseFiles = readPresetFiles(sourceDir)
    const sidecar = buildSourceSidecar({
      sourcePreset: 'oss-project',
      sourcePath: 'presets/oss-project',
      sourceVersion: '1.2.3',
      localId: 'local-demo',
      baseFiles,
    })
    writeSourceSidecar(localDir, {
      ...sidecar,
      baseFiles: undefined,
    })
    const files = readPresetFiles(sourceDir)
    for (const [path, content] of Object.entries(files)) {
      const full = join(localDir, path)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, content)
    }
    // Only upstream changed preset.json.
    const upstreamPresetPath = join(sourceDir, 'preset.json')
    const upstreamPreset = readJson(upstreamPresetPath)
    upstreamPreset.description = 'Upstream description changed while local stayed on base.'
    writeJson(upstreamPresetPath, upstreamPreset)

    let plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.deepEqual(plan.conflicts, [])
    assert.deepEqual(plan.changes, [{ path: 'preset.json', action: 'update' }])
    assert.equal(readJson(join(localDir, 'preset.json')).id, 'oss-project')

    // Both sides changed: conflict.
    writeFileSync(join(localDir, 'notes.md'), 'Local notes.\n')
    writeFileSync(join(sourceDir, 'notes.md'), 'Upstream notes.\n')
    plan = planUpgrade({ localDir, sourceDir, sidecar: readSourceSidecar(localDir) })
    assert.ok(plan.conflicts.some((conflict) => conflict.path === 'notes.md'))
  } finally {
    cleanup(root)
  }
})

test('upgrade CLI checks, applies, and reports conflicts without writing', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    let io = captureIo()
    assert.equal(run(['--root', root, '--check'], io), 0)
    assert.match(io.stdout.text, /Up to date/)

    io = captureIo()
    assert.equal(run(['--root', root, localDir, '--check', '--json'], io), 0)
    const clean = JSON.parse(io.stdout.text)
    assert.equal(clean.ok, true)
    assert.equal(clean.action, 'check')
    assert.deepEqual(clean.changes, [])

    const sourcePresetPath = join(sourceDir, 'preset.json')
    const sourcePreset = readJson(sourcePresetPath)
    sourcePreset.description = 'An upstream description that passes validation and merges cleanly.'
    writeJson(sourcePresetPath, sourcePreset)

    io = captureIo()
    assert.equal(run(['--root', root, 'local-demo', '--check'], io), 1)
    assert.match(io.stdout.text, /update/)
    assert.match(io.stdout.text, /--- preset\.json/)
    assert.match(io.stdout.text, /Run again with --apply/)
    const localBefore = readFileSync(join(localDir, 'preset.json'), 'utf8')
    assert.ok(localBefore.includes('A synthetic fixture preset used by the upgrade tests.'))

    io = captureIo()
    assert.equal(run(['--root', root, 'local-demo', '--apply', '--json'], io), 0)
    const applied = JSON.parse(io.stdout.text)
    assert.equal(applied.ok, true)
    assert.equal(applied.action, 'apply')
    assert.equal(applied.applied, 1)
    assert.equal(readJson(join(localDir, 'preset.json')).description, sourcePreset.description)

    io = captureIo()
    assert.equal(run(['--root', root, '--check'], io), 0)

    // Create a conflict: local and upstream change the same field differently.
    const localPreset = readJson(join(localDir, 'preset.json'))
    localPreset.name = 'Local Community Name'
    writeJson(join(localDir, 'preset.json'), localPreset)
    const upstream = readJson(sourcePresetPath)
    upstream.name = 'Upstream Community Name'
    writeJson(sourcePresetPath, upstream)
    const localConflictBefore = readFileSync(join(localDir, 'preset.json'), 'utf8')

    io = captureIo()
    assert.equal(run(['--root', root, 'local-demo', '--apply'], io), 1)
    assert.match(io.stdout.text, /conflict\s+preset\.json/)
    assert.match(io.stderr.text, /unresolved conflicts; nothing was written/)
    assert.equal(readFileSync(join(localDir, 'preset.json'), 'utf8'), localConflictBefore)

    io = captureIo()
    assert.equal(run(['--root', root, 'local-demo', '--check', '--json'], io), 1)
    const conflictReport = JSON.parse(io.stdout.text)
    assert.equal(conflictReport.ok, false)
    assert.equal(conflictReport.conflicts[0].path, 'preset.json')
  } finally {
    cleanup(root)
  }
})

test('upgrade CLI refuses invalid merges before writing', () => {
  const { root, sourceDir, localDir } = setupRepo()
  try {
    const sourcePresetPath = join(sourceDir, 'preset.json')
    const sourcePreset = readJson(sourcePresetPath)
    sourcePreset.risk = 'extreme'
    writeJson(sourcePresetPath, sourcePreset)
    const before = readFileSync(join(localDir, 'preset.json'), 'utf8')

    const io = captureIo()
    assert.equal(run(['--root', root, 'local-demo', '--apply', '--json'], io), 1)
    const report = JSON.parse(io.stdout.text)
    assert.equal(report.ok, false)
    assert.equal(report.applied, 0)
    assert.ok(report.validationErrors.some((error) => error.includes('risk')))
    assert.equal(readFileSync(join(localDir, 'preset.json'), 'utf8'), before)
  } finally {
    cleanup(root)
  }
})

test('upgrade CLI resolves target, source, and sidecar errors', () => {
  const { root, localDir } = setupRepo()
  try {
    assert.deepEqual(parseArgs([]), {
      target: undefined,
      action: 'check',
      source: undefined,
      sourceDir: undefined,
      root: undefined,
      json: false,
      help: false,
    })
    assert.equal(parseArgs(['--apply', '--json']).action, 'apply')
    assert.equal(parseArgs(['--dry-run']).action, 'check')
    assert.equal(parseArgs(['--source=other']).source, 'other')
    assert.throws(() => parseArgs(['--nope']), /Unknown option/)
    assert.throws(() => parseArgs(['one', 'two']), /Unexpected argument/)

    const io = captureIo()
    assert.equal(run(['--help'], io), 0)
    assert.match(io.stdout.text, /three-way merge/)

    // A second managed preset makes the target ambiguous.
    copyPresetToLocal('oss-project', 'Second', false, { root })
    assert.throws(() => run(['--root', root]), /Multiple local presets found/)

    // Unmanaged directory fails with a clear sidecar error.
    const plain = join(root, 'presets', 'local-plain')
    mkdirSync(plain, { recursive: true })
    assert.throws(() => run([plain, '--check', '--root', root]), /Not a managed local preset/)

    // Unknown source override fails before planning.
    assert.throws(
      () => run(['--root', root, 'local-demo', '--source', 'missing-source']),
      /Source preset "missing-source" not found/,
    )

    // Explicit source-dir works.
    const ioOverride = captureIo()
    assert.equal(
      run(['--root', root, 'local-demo', '--source-dir', join(root, 'presets', 'oss-project')], ioOverride),
      0,
    )
  } finally {
    cleanup(root)
  }
})

test('formatDiff and formatUpgradeReport show changes', () => {
  const diff = formatDiff('copy/welcome.md', 'old\nsame\n', 'new\nsame\n')
  assert.match(diff, /--- copy\/welcome\.md/)
  assert.match(diff, /-old/)
  assert.match(diff, /\+new/)
  assert.match(diff, / same/)
  const report = formatUpgradeReport(
    {
      sourceId: 'oss-project',
      conflicts: [{ path: 'a.md', message: 'overlapping edits' }],
      validationErrors: ['bad field'],
      changes: [{ path: 'b.md', action: 'update' }],
    },
    'presets/local-demo',
  )
  assert.match(report, /conflict\s+a\.md/)
  assert.match(report, /invalid\s+bad field/)
  assert.match(report, /update\s+b\.md/)
})
