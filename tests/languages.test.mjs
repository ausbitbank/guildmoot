import assert from 'node:assert/strict'
import test from 'node:test'
import { addLanguages, LANGUAGE_CATALOG, resolveLanguages } from '../scripts/lib/languages.mjs'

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
