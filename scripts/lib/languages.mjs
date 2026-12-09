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

const ALIASES = new Map([
  ...LANGUAGE_CATALOG.flatMap((entry) => [
    [entry.code.toLowerCase(), entry.code],
    [entry.key, entry.code],
    [entry.name, entry.code],
    [entry.label.toLowerCase(), entry.code],
  ]),
  ['pt', 'pt-BR'],
  ['pt-br', 'pt-BR'],
  ['zh', 'zh-CN'],
  ['zh-cn', 'zh-CN'],
  ['zh-tw', 'zh-TW'],
  ['cn', 'zh-CN'],
])

export function resolveLanguages(codes) {
  const resolved = []
  const seen = new Set()
  for (const raw of codes) {
    const code = ALIASES.get(String(raw).trim().toLowerCase())
    if (!code) throw new Error(`Unknown language "${raw}". Use a code, key, name, or label from the catalog.`)
    if (seen.has(code)) continue
    seen.add(code)
    resolved.push(LANGUAGE_CATALOG.find((entry) => entry.code === code))
  }
  return resolved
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
  const requested = resolveLanguages(codes)
  const channels = Array.isArray(preset.channels) ? preset.channels : []
  let category = (preset.categories ?? []).find(
    (item) => item.key === categoryKey || String(item.name).toLowerCase() === categoryKey.toLowerCase(),
  )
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
      if (options.updateTopics && existing.topic !== entry.topic) {
        existing.topic = entry.topic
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
      topic: entry.topic,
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
  preset.channels = [
    ...withoutLanguages.slice(0, insertAt),
    ...nextLanguages,
    ...withoutLanguages.slice(insertAt),
  ]

  return { category: category.key, added, reused, updated, total: nextLanguages.length }
}
