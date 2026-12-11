import { describe, expect, test } from 'bun:test'
import { buildAutoModRule, mergeForumTags, onboardingGaps } from '../src/setup'
import { preset as basePreset } from './helpers/fake-guild'

describe('mergeForumTags', () => {
  test('adds only missing tags', () => {
    const { added, skipped } = mergeForumTags(
      [
        { id: '1', name: 'question' },
        { id: '2', name: 'solved' },
      ],
      ['question', 'Bug', 'triaged'],
    )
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

describe('onboardingGaps', () => {
  const base = basePreset({
    onboarding: {
      welcomeChannel: 'welcome',
      rulesChannel: 'rules',
      roleMenuChannel: 'bot',
      nativeOnboarding: {
        enabled: true,
        promptTitle: 'Why are you here?',
        defaultChannels: ['welcome', 'rules', 'general', 'help', 'showcase', 'devchat', 'announcements'],
        options: [{ title: 'Looking around', channels: ['general'] }],
      },
    },
    automod: { enabled: false, rules: [], honeypotChannel: 'trap' },
    channels: [
      { key: 'welcome', name: 'welcome', type: 'text', category: 'community', access: 'open' },
      { key: 'rules', name: 'rules', type: 'text', category: 'community', access: 'read-only' },
      { key: 'bot', name: 'bot', type: 'text', category: 'community', access: 'read-only' },
      { key: 'trap', name: 'spam-trap', type: 'text', category: 'community', access: 'open' },
      { key: 'general', name: 'general', type: 'text', category: 'community', access: 'open' },
      { key: 'presets', name: 'preset-design', type: 'text', category: 'community', access: 'open' },
      { key: 'staffchat', name: 'staff-chat', type: 'text', category: 'community', access: 'staff' },
    ],
  })

  test('flags a role-menu channel that onboarding never assigns', () => {
    const gaps = onboardingGaps(base)
    expect(gaps.roleMenuHidden).toBe(true)
  })

  test('lists unassigned member channels but ignores staff and the honeypot', () => {
    const gaps = onboardingGaps(base)
    expect(gaps.channels).toEqual(['preset-design'])
  })

  test('reports nothing when every member channel is assigned', () => {
    const value = basePreset({
      ...base,
      onboarding: {
        ...base.onboarding,
        nativeOnboarding: {
          ...base.onboarding.nativeOnboarding!,
          defaultChannels: [...base.onboarding.nativeOnboarding!.defaultChannels!, 'bot', 'presets'],
        },
      },
    })
    expect(onboardingGaps(value)).toEqual({ roleMenuHidden: false, channels: [] })
  })

  test('reports nothing when onboarding is disabled', () => {
    const value = basePreset({
      ...base,
      onboarding: { ...base.onboarding, nativeOnboarding: { ...base.onboarding.nativeOnboarding!, enabled: false } },
    })
    expect(onboardingGaps(value)).toEqual({ roleMenuHidden: false, channels: [] })
  })
})
