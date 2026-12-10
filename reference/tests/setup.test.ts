import { describe, expect, test } from 'bun:test'
import { mergeForumTags } from '../src/setup'

describe('mergeForumTags', () => {
  test('adds only missing tags', () => {
    const { added, skipped } = mergeForumTags([{ id: '1', name: 'question' }, { id: '2', name: 'solved' }], [
      'question',
      'Bug',
      'triaged',
    ])
    expect(added).toEqual(['Bug', 'triaged'])
    expect(skipped).toEqual([])
  })

  test('matches case-insensitively', () => {
    const { added } = mergeForumTags([{ name: 'Question' }], ['question'])
    expect(added).toEqual([])
  })

  test('reports tags that would exceed the Discord limit', () => {
    const existing = Array.from({ length: 19 }, (_, index) => ({ id: String(index), name: `tag-${index}` }))
    const { added, skipped } = mergeForumTags(existing, ['extra-one', 'extra-two'])
    expect(added).toEqual(['extra-one'])
    expect(skipped).toEqual(['extra-two'])
  })

  test('reports everything as skipped when the forum is full', () => {
    const existing = Array.from({ length: 20 }, (_, index) => ({ id: String(index), name: `tag-${index}` }))
    const { added, skipped } = mergeForumTags(existing, ['new'])
    expect(added).toEqual([])
    expect(skipped).toEqual(['new'])
  })
})
