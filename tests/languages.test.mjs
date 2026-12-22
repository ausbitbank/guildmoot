import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addLanguages,
  LANGUAGE_CATALOG,
  listConfiguredLanguages,
  mergeLanguageCatalog,
  removeLanguages,
  renderLanguageTopic,
  resolveLanguages,
} from '../scripts/lib/languages.mjs'

function preset() {
  return {
    categories: [
      { key: 'community', name: 'Community' },
      { key: 'languages', name: '🌍 Languages' },
    ],
    channels: [
      { key: 'general', name: 'general', type: 'text', category: 'community', access: 'open', topic: 'General.' },
      { key: 'deutsch', name: 'deutsch', type: 'text', category: 'languages', access: 'open', topic: 'Old topic.' },
      { key: 'french', name: 'french', type: 'text', category: 'languages', access: 'open', topic: 'Ancien sujet.' },
      { key: 'help', name: 'help', type: 'text', category: 'community', access: 'open', topic: 'Help.' },
    ],
  }
}

test('adds missing languages and reuses existing ones without duplicates', () => {
  const data = preset()
  const result = addLanguages(data, ['de', 'en', 'fr', 'ja'], { reorder: true })
  assert.deepEqual(result.added, ['english', 'japanese'])
  assert.deepEqual(result.reused, ['deutsch', 'french'])
  assert.equal(result.total, 4)
  assert.deepEqual(
    data.channels.map((channel) => channel.key),
    ['general', 'deutsch', 'english', 'french', 'japanese', 'help'],
  )

  const again = addLanguages(data, ['de', 'en', 'fr', 'ja'], { reorder: true })
  assert.deepEqual(again.added, [])
  assert.equal(data.channels.filter((channel) => channel.category === 'languages').length, 4)
})

test('appends new languages in requested order by default', () => {
  const data = preset()
  addLanguages(data, ['ja', 'en'])
  assert.deepEqual(
    data.channels.filter((channel) => channel.category === 'languages').map((channel) => channel.key),
    ['deutsch', 'french', 'japanese', 'english'],
  )
})

test('matches an existing channel by name even when its key differs', () => {
  const data = preset()
  data.channels[1] = { ...data.channels[1], key: 'german', name: 'deutsch' }
  const result = addLanguages(data, ['de'])
  assert.deepEqual(result.reused, ['german'])
  assert.equal(data.channels.filter((channel) => channel.category === 'languages').length, 2)
})

test('leaves existing topics alone unless asked to update them', () => {
  const data = preset()
  addLanguages(data, ['de'])
  assert.equal(data.channels.find((channel) => channel.key === 'deutsch').topic, 'Old topic.')

  addLanguages(data, ['de'], { updateTopics: true })
  assert.equal(
    data.channels.find((channel) => channel.key === 'deutsch').topic,
    LANGUAGE_CATALOG.find((entry) => entry.code === 'de').topic,
  )
})

test('resolves codes, keys, labels, and aliases', () => {
  assert.deepEqual(
    resolveLanguages(['pt', 'zh', '繁體中文', 'portuguese-brasil']).map((entry) => entry.code),
    ['pt-BR', 'zh-CN', 'zh-TW'],
  )
  assert.throws(() => resolveLanguages(['nope']), /Unknown language/)
})

test('requires a language category unless asked to create one', () => {
  const data = preset()
  data.categories = data.categories.filter((category) => category.key !== 'languages')
  data.channels = data.channels.filter((channel) => channel.category !== 'languages')
  assert.throws(() => addLanguages(data, ['de']), /no category/)

  const result = addLanguages(data, ['de', 'ja'], { createCategory: true })
  assert.equal(result.category, 'languages')
  assert.equal(data.categories.find((category) => category.key === 'languages').name, '🌍 Languages')
  assert.deepEqual(
    data.channels.filter((channel) => channel.category === 'languages').map((channel) => channel.key),
    ['deutsch', 'japanese'],
  )
})

test('renders [PROJECT] in language topics from preset.name', () => {
  assert.equal(
    renderLanguageTopic('Chat about [PROJECT] in [PROJECT]', { name: '  Demo Community  ' }),
    'Chat about Demo Community in Demo Community',
  )
  assert.equal(renderLanguageTopic('Chat about [PROJECT]', {}), 'Chat about [PROJECT]')
  assert.equal(renderLanguageTopic('Chat about [PROJECT]', { name: '   ' }), 'Chat about [PROJECT]')

  const data = {
    name: 'Demo Community',
    categories: [{ key: 'languages', name: 'Languages' }],
    channels: [],
  }
  const custom = [
    {
      code: 'sv',
      key: 'svenska',
      name: 'svenska',
      label: 'Svenska',
      topic: 'Chat about [PROJECT] på svenska.',
    },
  ]
  addLanguages(data, ['sv'], { catalog: custom })
  const channel = data.channels[0]
  assert.equal(channel.key, 'svenska')
  assert.equal(channel.topic, 'Chat about Demo Community på svenska.')

  const builtInDefault = normalizeTopicFor(data)
  assert.equal(builtInDefault, 'Chat in Norsk about Demo Community. Ask questions, share ideas, and give feedback.')
})

function normalizeTopicFor(data) {
  addLanguages(data, ['no'], {
    catalog: [{ code: 'no', label: 'Norsk' }],
  })
  return data.channels.find((channel) => channel.key === 'norsk').topic
}

test('lists configured languages with catalog metadata', () => {
  const data = preset()
  data.channels.push({
    key: 'custom-room',
    name: 'custom-room',
    type: 'text',
    category: 'languages',
    access: 'open',
    topic: 'Custom topic.',
  })
  const configured = listConfiguredLanguages(data)
  assert.deepEqual(
    configured.map((entry) => [entry.key, entry.code, entry.label]),
    [
      ['deutsch', 'de', 'Deutsch'],
      ['french', 'fr', 'Français'],
      ['custom-room', null, null],
    ],
  )
  assert.equal(configured[0].topic, 'Old topic.')

  const withCustom = listConfiguredLanguages(data, {
    catalog: [{ code: 'xx', key: 'custom-room', name: 'custom-room', label: 'Custom' }],
  })
  assert.deepEqual(
    withCustom.map((entry) => entry.code),
    ['de', 'fr', 'xx'],
  )
  assert.deepEqual(listConfiguredLanguages({ ...data, categories: [{ key: 'community', name: 'Community' }] }), [])
})

test('merges custom catalogs, resolves aliases, and overrides built-in entries', () => {
  const merged = mergeLanguageCatalog([
    {
      code: 'sv',
      key: 'svenska',
      name: 'svenska',
      label: 'Svenska',
      aliases: ['se', 'svenska'],
      topic: 'Prata om [PROJECT] på svenska.',
    },
    { code: 'de', key: 'german', name: 'german', label: 'Deutsch (custom)', topic: 'Benutzerdefiniert.' },
  ])
  assert.equal(merged.length, LANGUAGE_CATALOG.length + 1)
  const resolved = resolveLanguages(['se', 'svenska'], merged)
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].code, 'sv')
  assert.equal(resolveLanguages(['de'], merged)[0].key, 'german')
  assert.throws(() => mergeLanguageCatalog({ languages: 'nope' }), /must be an array/)
  assert.throws(() => mergeLanguageCatalog([{ label: 'No code' }]), /missing "code"/)
})

test('removeLanguages requires confirmation and reports live reconcile warnings', () => {
  const data = preset()
  assert.throws(() => removeLanguages(data, ['de']), /explicit confirmation/)
  assert.equal(data.channels.filter((channel) => channel.category === 'languages').length, 2)

  const result = removeLanguages(data, ['de'], { confirm: true })
  assert.deepEqual(result.removed, ['deutsch'])
  assert.equal(result.total, 1)
  assert.match(result.warnings[0], /live reconcile required/)
  assert.deepEqual(
    data.channels.filter((channel) => channel.category === 'languages').map((channel) => channel.key),
    ['french'],
  )
  assert.ok(data.channels.some((channel) => channel.key === 'general'))

  assert.throws(() => removeLanguages(data, ['de'], { confirm: true }), /is not configured/)
  assert.throws(() => removeLanguages(data, [], { confirm: true }), /Pass language codes/)
  assert.throws(() => removeLanguages({ categories: [], channels: [] }, ['de'], { confirm: true }), /no category/)
})

function cliPreset() {
  return {
    schemaVersion: 1,
    id: 'oss-project',
    name: 'Demo Community',
    description: 'A synthetic fixture preset used by the languages CLI tests.',
    risk: 'low',
    categories: [
      { key: 'community', name: 'Community', purpose: 'General conversation and updates.' },
      { key: 'languages', name: 'Languages', purpose: 'Conversation in other languages.' },
    ],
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
      { key: 'deutsch', name: 'deutsch', type: 'text', category: 'languages', access: 'open', topic: 'Altes Thema.' },
      { key: 'french', name: 'french', type: 'text', category: 'languages', access: 'open', topic: 'Ancien sujet.' },
    ],
    onboarding: { welcomeChannel: 'welcome', rulesChannel: 'rules', roleMenuChannel: 'role-menu' },
    automod: { enabled: false, rules: [] },
    copy: { welcome: 'copy/welcome.md', rules: 'copy/rules.md' },
  }
}

function runCli(args) {
  return spawnSync(process.execPath, ['scripts/add-languages.mjs', ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
  })
}

function withCliRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'guildmoot-languages-cli-'))
  try {
    const presetPath = join(root, 'preset.json')
    writeFileSync(presetPath, `${JSON.stringify(cliPreset(), null, 2)}\n`)
    return fn({ root, presetPath })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('languages CLI lists configured languages and the active catalog', () => {
  withCliRoot(({ root, presetPath }) => {
    const listed = runCli([presetPath, '--list'])
    assert.equal(listed.status, 0, listed.stderr)
    assert.match(listed.stdout, /Configured languages .*: 2/)
    assert.match(listed.stdout, /de\s+deutsch/)
    assert.match(listed.stdout, /fr\s+french/)
    assert.match(listed.stdout, /Altes Thema\./)

    const catalog = runCli([presetPath, '--list-catalog'])
    assert.equal(catalog.status, 0, catalog.stderr)
    assert.match(catalog.stdout, /Language catalog \(12 entries\)/)
    assert.match(catalog.stdout, /pt-BR/)

    const customCatalog = join(root, 'catalog.json')
    writeFileSync(
      customCatalog,
      JSON.stringify([
        {
          code: 'sv',
          key: 'svenska',
          name: 'svenska',
          label: 'Svenska',
          topic: 'Chat about [PROJECT] på svenska.',
        },
      ]),
    )
    const customList = runCli([presetPath, '--list-catalog', '--catalog', customCatalog])
    assert.equal(customList.status, 0, customList.stderr)
    assert.match(customList.stdout, /13 entries/)
    assert.match(customList.stdout, /svenska/)
  })
})

test('languages CLI adds custom languages, substitutes [PROJECT], and supports --dry-run', () => {
  withCliRoot(({ root, presetPath }) => {
    const before = readFileSync(presetPath, 'utf8')
    const dry = runCli([
      presetPath,
      '--add',
      'sv=Svenska|Chat about [PROJECT] på svenska.',
      '--add=no=Norsk|Snakk om [PROJECT].',
      '--dry-run',
    ])
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /Would update/)
    assert.match(dry.stdout, /added:\s+svenska, norsk/)
    assert.match(dry.stdout, /reused:\s+deutsch|reused:\s+none/)
    assert.equal(readFileSync(presetPath, 'utf8'), before)

    const applied = runCli([
      presetPath,
      '--add',
      'sv=Svenska|Chat about [PROJECT] på svenska.',
      '--add=no=Norsk|Snakk om [PROJECT].',
    ])
    assert.equal(applied.status, 0, applied.stderr)
    assert.match(applied.stdout, /Updated/)
    const data = JSON.parse(readFileSync(presetPath, 'utf8'))
    const svenska = data.channels.find((channel) => channel.key === 'svenska')
    assert.equal(svenska.name, 'svenska')
    assert.equal(svenska.topic, 'Chat about Demo Community på svenska.')
    const norsk = data.channels.find((channel) => channel.key === 'norsk')
    assert.equal(norsk.topic, 'Snakk om Demo Community.')
    assert.equal(data.channels.find((channel) => channel.key === 'deutsch').topic, 'Altes Thema.')

    const catalogPath = join(root, 'catalog.json')
    writeFileSync(
      catalogPath,
      JSON.stringify({
        languages: [
          {
            code: 'xx',
            key: 'custom',
            name: 'custom',
            label: 'Custom Language',
            topic: 'Talk [PROJECT] custom.',
          },
        ],
      }),
    )
    const fromCatalog = runCli([presetPath, '--catalog', catalogPath, '--languages=xx', '--dry-run'])
    assert.equal(fromCatalog.status, 0, fromCatalog.stderr)
    assert.match(fromCatalog.stdout, /Would update/)
    assert.match(fromCatalog.stdout, /added:\s+custom/)
    assert.equal(
      JSON.parse(readFileSync(presetPath, 'utf8')).channels.some((c) => c.key === 'custom'),
      false,
    )

    const customApplied = runCli([presetPath, '--catalog', catalogPath, '--languages=xx'])
    assert.equal(customApplied.status, 0, customApplied.stderr)
    const customChannel = JSON.parse(readFileSync(presetPath, 'utf8')).channels.find((c) => c.key === 'custom')
    assert.equal(customChannel.topic, 'Talk Demo Community custom.')

    const updateDry = runCli([presetPath, '--languages=de', '--update-topics', '--reorder', '--dry-run'])
    assert.equal(updateDry.status, 0, updateDry.stderr)
    assert.match(updateDry.stdout, /topics:\s+deutsch/)
    assert.equal(
      JSON.parse(readFileSync(presetPath, 'utf8')).channels.find((c) => c.key === 'deutsch').topic,
      'Altes Thema.',
    )

    const updateApplied = runCli([presetPath, '--languages=de', '--update-topics', '--reorder'])
    assert.equal(updateApplied.status, 0, updateApplied.stderr)
    const updated = JSON.parse(readFileSync(presetPath, 'utf8'))
    assert.equal(
      updated.channels.find((c) => c.key === 'deutsch').topic,
      LANGUAGE_CATALOG.find((entry) => entry.code === 'de').topic,
    )
    assert.equal(updated.channels.filter((c) => c.category === 'languages')[0].key, 'deutsch')
  })
})

test('languages CLI supports bare --add, --all, category creation, and validation errors', () => {
  withCliRoot(({ root, presetPath }) => {
    const data = JSON.parse(readFileSync(presetPath, 'utf8'))
    data.categories = data.categories.filter((category) => category.key !== 'languages')
    data.channels = data.channels.filter((channel) => channel.category !== 'languages')
    writeFileSync(presetPath, `${JSON.stringify(data, null, 2)}\n`)

    const missingCategory = runCli([presetPath, '--languages=de'])
    assert.equal(missingCategory.status, 1)
    assert.match(missingCategory.stderr, /no category/)

    const created = runCli([
      presetPath,
      '--languages=de,ja',
      '--create-category',
      '--category-name=Sprachen',
      '--dry-run',
    ])
    assert.equal(created.status, 0, created.stderr)
    assert.match(created.stdout, /Would update/)
    assert.equal(
      JSON.parse(readFileSync(presetPath, 'utf8')).categories.some((c) => c.key === 'languages'),
      false,
    )

    const bare = runCli([
      presetPath,
      '--languages=de,ja',
      '--create-category',
      '--category-name=Sprachen',
      '--add',
      '--code',
      'sv',
      '--label',
      'Svenska',
      '--topic',
      'Prata [PROJECT].',
      '--dry-run',
    ])
    assert.equal(bare.status, 0, bare.stderr)
    assert.match(bare.stdout, /added:\s+deutsch, japanese, svenska/)
    assert.match(bare.stdout, /reused:\s+none/)
    assert.match(bare.stdout, /Sprachen|category: languages/)

    const all = runCli([presetPath, '--all', '--create-category', '--dry-run'])
    assert.equal(all.status, 0, all.stderr)
    assert.match(all.stdout, /total:\s+12 language channel\(s\)/)

    const unknown = runCli([presetPath, '--languages=xx', '--create-category'])
    assert.equal(unknown.status, 1)
    assert.match(unknown.stderr, /Unknown language/)

    const noArgs = runCli([presetPath])
    assert.equal(noArgs.status, 1)
    assert.match(noArgs.stderr, /Pass --languages=<list>/)

    const help = runCli(['--help'])
    assert.equal(help.status, 0)
    assert.match(help.stdout, /Guildmoot languages v2/)

    const missingPreset = runCli([join(root, 'missing.json'), '--list'])
    assert.equal(missingPreset.status, 1)
    assert.match(missingPreset.stderr, /Preset not found/)
  })
})

test('languages CLI guards --remove with confirmation and warns about live reconcile', () => {
  withCliRoot(({ root, presetPath }) => {
    const before = readFileSync(presetPath, 'utf8')
    const refused = runCli([presetPath, '--remove=de'])
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /explicit confirmation/)
    assert.match(refused.stderr, /live reconcile/)
    assert.equal(readFileSync(presetPath, 'utf8'), before)

    const dry = runCli([presetPath, '--remove', 'de', '--confirm', '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.match(dry.stdout, /Would update/)
    assert.match(dry.stdout, /removed:\s+deutsch/)
    assert.match(dry.stdout, /warning:\s+live reconcile required/)
    assert.equal(readFileSync(presetPath, 'utf8'), before)

    const combined = runCli([presetPath, '--remove=de', '--languages=ja', '--confirm'])
    assert.equal(combined.status, 1)
    assert.match(combined.stderr, /Use --remove by itself/)

    const applied = runCli([presetPath, '--remove=de,fr', '--confirm'])
    assert.equal(applied.status, 0, applied.stderr)
    assert.match(applied.stdout, /Updated/)
    assert.match(applied.stdout, /removed:\s+deutsch, french/)
    assert.match(applied.stdout, /total:\s+0 language channel\(s\)/)
    assert.match(applied.stdout, /warning:\s+live reconcile required/)
    const after = JSON.parse(readFileSync(presetPath, 'utf8'))
    assert.equal(
      after.channels.some((channel) => channel.category === 'languages'),
      false,
    )
    assert.equal(
      after.channels.some((channel) => channel.key === 'general'),
      true,
    )

    const unknown = runCli([presetPath, '--remove=de', '--confirm'])
    assert.equal(unknown.status, 1)
    assert.match(unknown.stderr, /not configured/)

    const customCatalog = join(root, 'catalog.json')
    writeFileSync(customCatalog, JSON.stringify([{ code: 'xx', key: 'custom', name: 'custom', label: 'Custom' }]))
    const addCustom = runCli([presetPath, '--catalog', customCatalog, '--add=custom'])
    assert.equal(addCustom.status, 0, addCustom.stderr)
    const removeCustom = runCli([presetPath, '--catalog', customCatalog, '--remove=xx', '--confirm'])
    assert.equal(removeCustom.status, 0, removeCustom.stderr)
    assert.match(removeCustom.stdout, /removed:\s+custom/)
  })
})
