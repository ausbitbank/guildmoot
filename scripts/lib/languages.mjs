// Common Discord language rooms. Keys and names stay ASCII so they are easy to
// type in commands and URLs; topics use the language itself.
export const LANGUAGE_CATALOG = [
  {
    code: 'de',
    key: 'deutsch',
    name: 'deutsch',
    label: 'Deutsch',
    topic: 'Deutschsprachiger Austausch. Fragen, Ideen und Feedback auf Deutsch.',
  },
  {
    code: 'en',
    key: 'english',
    name: 'english',
    label: 'English',
    topic: 'English chat about the project. Questions, ideas, and feedback.',
  },
  {
    code: 'fr',
    key: 'french',
    name: 'french',
    label: 'Français',
    topic: 'Discussions en français. Questions, idées et retours.',
  },
  {
    code: 'it',
    key: 'italian',
    name: 'italian',
    label: 'Italiano',
    topic: 'Discussioni in italiano. Domande, idee e feedback.',
  },
  {
    code: 'pl',
    key: 'polish',
    name: 'polish',
    label: 'Polski',
    topic: 'Rozmowy po polsku. Pytania, pomysły i opinie.',
  },
  {
    code: 'es',
    key: 'spanish',
    name: 'spanish',
    label: 'Español',
    topic: 'Conversaciones en español. Preguntas, ideas y comentarios.',
  },
  {
    code: 'pt-BR',
    key: 'portuguese-brasil',
    name: 'portuguese-brasil',
    label: 'Português (Brasil)',
    topic: 'Conversas em português do Brasil. Perguntas, ideias e feedback.',
  },
  {
    code: 'tr',
    key: 'turkish',
    name: 'turkish',
    label: 'Türkçe',
    topic: 'Türkçe sohbet. Sorular, fikirler ve geri bildirim.',
  },
  {
    code: 'zh-CN',
    key: 'chinese-simplified',
    name: 'chinese-simplified',
    label: '简体中文',
    topic: '简体中文交流。提问、想法和反馈。',
  },
  {
    code: 'zh-TW',
    key: 'chinese-traditional',
    name: 'chinese-traditional',
    label: '繁體中文',
    topic: '繁體中文交流。提問、想法和回饋。',
  },
  {
    code: 'ja',
    key: 'japanese',
    name: 'japanese',
    label: '日本語',
    topic: '日本語での交流。質問、アイデア、フィードバック。',
  },
  {
    code: 'ko',
    key: 'korean',
    name: 'korean',
    label: '한국어',
    topic: '한국어로 소통해요. 질문, 아이디어, 피드백.',
  },
]

const CODE_ALIASES = new Map([
  ['pt', 'pt-BR'],
  ['pt-br', 'pt-BR'],
  ['zh', 'zh-CN'],
  ['zh-cn', 'zh-CN'],
  ['zh-tw', 'zh-TW'],
  ['cn', 'zh-CN'],
])

function slugifyKey(value) {
  const slug = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  if (!slug) return ''
  return /^[a-z]/.test(slug) ? slug : `lang-${slug}`
}

/** Normalize a custom catalog entry into the shape used by addLanguages. */
export function normalizeLanguageEntry(raw, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Custom catalog entry ${index + 1} must be an object`)
  }
  const code = String(raw.code ?? raw.key ?? raw.name ?? '').trim()
  if (!code) throw new Error(`Custom catalog entry ${index + 1} is missing "code"`)
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/.test(code)) {
    throw new Error(`Custom catalog entry ${index + 1} has invalid code "${code}"`)
  }
  const label = String(raw.label ?? raw.name ?? raw.code ?? code).trim() || code
  const key = slugifyKey(raw.key ?? raw.name ?? raw.label ?? code) || slugifyKey(code) || 'language'
  const name = String(raw.name ?? key).trim() || key
  const topic =
    String(raw.topic ?? `Chat in ${label} about [PROJECT]. Ask questions, share ideas, and give feedback.`).trim() ||
    `Chat in ${label}.`
  const entry = { code, key, name, label, topic }
  if (Array.isArray(raw.aliases)) {
    entry.aliases = raw.aliases.map((alias) => String(alias)).filter(Boolean)
  }
  return entry
}

/** Merge custom catalog entries over the built-in catalog. */
export function mergeLanguageCatalog(entries = []) {
  const custom = Array.isArray(entries) ? entries : (entries?.languages ?? [])
  if (!Array.isArray(custom)) throw new Error('Custom language catalog must be an array')
  const catalog = LANGUAGE_CATALOG.map((entry) => ({ ...entry }))
  custom.forEach((raw, index) => {
    const entry = normalizeLanguageEntry(raw, index)
    const existing = catalog.findIndex((item) => item.code === entry.code)
    if (existing === -1) catalog.push(entry)
    else catalog[existing] = { ...catalog[existing], ...entry }
  })
  return catalog
}

function buildAliases(catalog) {
  const aliases = new Map()
  for (const [alias, code] of CODE_ALIASES) {
    if (catalog.some((entry) => entry.code === code)) aliases.set(alias, code)
  }
  for (const entry of catalog) {
    const keys = [
      entry.code,
      entry.key,
      entry.name,
      entry.label,
      ...(Array.isArray(entry.aliases) ? entry.aliases : []),
    ]
    for (const value of keys) {
      if (typeof value !== 'string' || !value.trim()) continue
      aliases.set(value.trim().toLowerCase(), entry.code)
    }
  }
  return aliases
}

export function resolveLanguages(codes, catalog = LANGUAGE_CATALOG) {
  const activeCatalog = mergeLanguageCatalog(catalog)
  const aliases = buildAliases(activeCatalog)
  const resolved = []
  const seen = new Set()
  for (const raw of codes) {
    const code = aliases.get(String(raw).trim().toLowerCase())
    if (!code) throw new Error(`Unknown language "${raw}". Use a code, key, name, or label from the catalog.`)
    if (seen.has(code)) continue
    seen.add(code)
    resolved.push(activeCatalog.find((entry) => entry.code === code))
  }
  return resolved
}

/** Replace the [PROJECT] placeholder in topics with the preset name. */
export function renderLanguageTopic(topic, preset) {
  const text = String(topic ?? '')
  const name = typeof preset?.name === 'string' ? preset.name.trim() : ''
  if (!name) return text
  return text.replaceAll('[PROJECT]', name)
}

function resolveCategory(preset, categoryKey) {
  return (preset.categories ?? []).find(
    (item) => item.key === categoryKey || String(item.name).toLowerCase() === categoryKey.toLowerCase(),
  )
}

/** List the language channels currently configured in a preset category. */
export function listConfiguredLanguages(preset, options = {}) {
  const categoryKey = options.category ?? 'languages'
  const category = resolveCategory(preset, categoryKey)
  const catalog = mergeLanguageCatalog(options.catalog ?? [])
  if (!category) return []
  const channels = Array.isArray(preset.channels) ? preset.channels : []
  return channels
    .filter((channel) => channel.category === category.key)
    .map((channel) => {
      const entry = catalog.find((item) => item.key === channel.key || item.name === channel.name)
      return {
        key: channel.key,
        name: channel.name,
        topic: channel.topic,
        code: entry?.code ?? null,
        label: entry?.label ?? null,
      }
    })
}

/**
 * Add or reuse language channels in a parsed preset.
 *
 * Existing channels are matched by key or name, so a preset that already has
 * `deutsch` is never given a second German room. The function mutates
 * `preset.channels` and returns what changed.
 */
export function addLanguages(preset, codes, options = {}) {
  const categoryKey = options.category ?? 'languages'
  const catalog = mergeLanguageCatalog(options.catalog ?? [])
  const requested = resolveLanguages(codes, catalog)
  const channels = Array.isArray(preset.channels) ? preset.channels : []
  let category = resolveCategory(preset, categoryKey)
  if (!category && options.createCategory) {
    category = {
      key: categoryKey,
      name: options.categoryName ?? '🌍 Languages',
      purpose: 'Conversation and support in other languages.',
    }
    preset.categories ??= []
    preset.categories.push(category)
  }
  if (!category) {
    throw new Error(
      `Preset has no category "${categoryKey}". Add it first, pass --category=<key>, or use --create-category.`,
    )
  }

  const inCategory = channels.filter((channel) => channel.category === category.key)
  const byKey = new Map(inCategory.map((channel) => [channel.key, channel]))
  const byName = new Map(inCategory.map((channel) => [channel.name, channel]))
  const added = []
  const reused = []
  const updated = []

  const selected = requested.map((entry) => {
    const existing = byKey.get(entry.key) ?? byName.get(entry.name)
    if (existing) {
      reused.push(existing.key)
      const topic = renderLanguageTopic(entry.topic, preset)
      if (options.updateTopics && existing.topic !== topic) {
        existing.topic = topic
        updated.push(existing.key)
      }
      return existing
    }
    const channel = {
      key: entry.key,
      name: entry.name,
      type: 'text',
      category: category.key,
      access: 'open',
      topic: renderLanguageTopic(entry.topic, preset),
    }
    added.push(channel.key)
    return channel
  })

  const selectedKeys = new Set(selected.map((channel) => channel.key))
  const leftovers = inCategory.filter((channel) => !selectedKeys.has(channel.key))
  let nextLanguages
  if (options.reorder) {
    nextLanguages = [...selected, ...leftovers]
  } else {
    const addedSet = new Set(added)
    nextLanguages = [...inCategory, ...selected.filter((channel) => addedSet.has(channel.key))]
  }

  const firstIndex = channels.findIndex((channel) => channel.category === category.key)
  const withoutLanguages = channels.filter((channel) => channel.category !== category.key)
  const insertAt = firstIndex === -1 ? withoutLanguages.length : firstIndex
  preset.channels = [...withoutLanguages.slice(0, insertAt), ...nextLanguages, ...withoutLanguages.slice(insertAt)]

  return { category: category.key, added, reused, updated, total: nextLanguages.length }
}

/**
 * Remove language channels from a category. Removing a channel from the
 * preset never deletes the Discord channel itself, so the caller should warn
 * that a live reconcile is required. Requires explicit confirmation.
 */
export function removeLanguages(preset, codes, options = {}) {
  if (options.confirm !== true) {
    throw new Error('Refusing to remove languages without explicit confirmation (pass --confirm / confirm: true).')
  }
  const categoryKey = options.category ?? 'languages'
  const category = resolveCategory(preset, categoryKey)
  if (!category) {
    throw new Error(`Preset has no category "${categoryKey}". Pass --category=<key> to choose the language category.`)
  }
  const catalog = mergeLanguageCatalog(options.catalog ?? [])
  const aliases = buildAliases(catalog)
  const channels = Array.isArray(preset.channels) ? preset.channels : []
  const inCategory = channels.filter((channel) => channel.category === category.key)
  const requested = Array.isArray(codes) ? codes : String(codes ?? '').split(',')
  const tokens = requested.map((token) => String(token).trim()).filter(Boolean)
  if (tokens.length === 0) throw new Error('Pass language codes to remove (--remove=<list>).')

  const matched = new Map()
  for (const token of tokens) {
    const lower = token.toLowerCase()
    const catalogCode = aliases.get(lower)
    const entry = catalogCode ? catalog.find((item) => item.code === catalogCode) : null
    const channel =
      inCategory.find(
        (item) =>
          (entry && (item.key === entry.key || item.name === entry.name)) ||
          item.key.toLowerCase() === lower ||
          item.name.toLowerCase() === lower,
      ) ?? null
    if (!channel) {
      throw new Error(`Language "${token}" is not configured in category "${category.key}"`)
    }
    matched.set(channel.key, channel)
  }

  const removed = [...matched.keys()]
  const withoutRemoved = channels.filter((channel) => !matched.has(channel.key))
  preset.channels = withoutRemoved
  const total = withoutRemoved.filter((channel) => channel.category === category.key).length
  return {
    category: category.key,
    removed,
    total,
    warnings: [
      'live reconcile required: removing a language from preset.json does not delete the Discord channel; reconcile live and remove it manually if desired.',
    ],
  }
}
