import { describe, expect, test } from 'bun:test'
import { buildAutoModRule, mergeForumTags } from '../src/setup'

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

describe('buildAutoModRule', () => {
  const spec = {
    key: 'invites',
    name: 'Invite links',
    trigger: 'keyword' as const,
    actions: ['block', 'alert'] as ('block' | 'alert')[],
    keywords: ['discord.gg/'],
    customMessage: 'No invite links.',
    rationale: 'Stops invite spam.',
  }

  test('maps exempt channels to ids', () => {
    const rule = buildAutoModRule({
      spec,
      guildName: 'Example',
      modlogId: 'log',
      staffRoleIds: [],
      adminRoleIds: [],
      exemptRoleIds: [],
      exemptChannelIds: ['showcase', 'showcase', ''],
      canTimeout: true,
    })
    expect(rule.exemptChannels).toEqual(['showcase'])
    expect(rule.name).toBe('Example · Invite links')
    expect(rule.triggerMetadata).toMatchObject({ keywordFilter: ['discord.gg/'] })
  })

  test('defaults to no exempt channels', () => {
    const rule = buildAutoModRule({
      spec,
      guildName: 'Example',
      modlogId: 'log',
      staffRoleIds: ['staff'],
      adminRoleIds: ['admin'],
      exemptRoleIds: [],
      canTimeout: true,
    })
    expect(rule.exemptChannels).toEqual([])
    expect(rule.exemptRoles).toEqual(['staff', 'admin'])
  })
})
