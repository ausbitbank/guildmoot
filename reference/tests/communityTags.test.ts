import { describe, expect, test } from 'bun:test'
import { ChannelType, type ThreadChannel } from 'discord.js'
import { addTag, applyStatusTag } from '../src/community/tags'

function thread(tags: { id: string; name: string }[], applied: string[] = []) {
  const calls: string[][] = []
  const value = {
    appliedTags: applied,
    parent: { type: ChannelType.GuildForum, availableTags: tags },
    setAppliedTags: async (next: string[]) => {
      calls.push(next)
      value.appliedTags = next
    },
  }
  return { value: value as unknown as ThreadChannel, calls }
}

const tags = [
  { id: 'idea', name: 'idea' },
  { id: 'planned', name: 'planned' },
  { id: 'question', name: 'question' },
]

describe('forum tags', () => {
  test('adds a missing tag once', async () => {
    const { value, calls } = thread(tags, ['question'])
    await addTag(value, 'idea')
    await addTag(value, 'idea')
    expect(calls).toEqual([['question', 'idea']])
  })

  test('replaces the previous status tag and keeps unrelated tags', async () => {
    const { value, calls } = thread(tags, ['question', 'idea'])
    await applyStatusTag(value, 'planned')
    expect(calls).toEqual([['question', 'planned']])
  })
})
