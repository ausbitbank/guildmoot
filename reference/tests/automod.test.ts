import { describe, expect, test } from 'bun:test'
import { AutoModerationActionType, AutoModerationRuleTriggerType } from 'discord.js'
import { join, resolve } from 'node:path'
import { autoModRuleName, duplicateAutoModRules, findAutoModRule } from '../src/automod'
import { loadPreset } from '../src/preset'
import { buildAutoModRule } from '../src/setup'

const root = resolve(import.meta.dir, '..', '..')
const loaded = loadPreset(join(root, 'presets', 'token-community', 'preset.json'))
const rule = (key: string) => loaded.preset.automod.rules.find((item) => item.key === key)!

describe('AutoMod rule builder', () => {
  const base = {
    guildName: 'Test Guild',
    modlogId: '999',
    staffRoleIds: ['staff'],
    adminRoleIds: ['admin'],
    exemptRoleIds: ['exempt'],
    canTimeout: true,
  }

  test('prefixes rule names with the guild name', () => {
    const options = buildAutoModRule({ ...base, spec: rule('spam') })
    expect(options.name).toBe('Test Guild · Spam')
  })

  test('never adds a timeout to the Spam trigger', () => {
    const options = buildAutoModRule({ ...base, spec: rule('spam') })
    expect(options.triggerType).toBe(AutoModerationRuleTriggerType.Spam)
    expect(options.actions.some((action) => action.type === AutoModerationActionType.Timeout)).toBe(false)
  })

  test('adds timeout and alert to a keyword rule', () => {
    const options = buildAutoModRule({ ...base, spec: rule('scam-phrases') })
    expect(options.triggerType).toBe(AutoModerationRuleTriggerType.Keyword)
    expect(options.actions.some((action) => action.type === AutoModerationActionType.Timeout)).toBe(true)
    expect(options.actions.some((action) => action.type === AutoModerationActionType.SendAlertMessage)).toBe(true)
  })

  test('keeps security vocabulary alert-only', () => {
    const options = buildAutoModRule({ ...base, spec: rule('security-vocabulary') })
    expect(options.actions).toHaveLength(1)
    expect(options.actions[0]?.type).toBe(AutoModerationActionType.SendAlertMessage)
  })

  test('uses member interaction blocking for profile rules', () => {
    const options = buildAutoModRule({ ...base, spec: rule('scam-profiles') })
    expect(options.triggerType).toBe(AutoModerationRuleTriggerType.MemberProfile)
    expect(options.actions.some((action) => action.type === AutoModerationActionType.BlockMemberInteraction)).toBe(true)
  })

  test('exempts staff, admins, and explicit roles', () => {
    const options = buildAutoModRule({ ...base, spec: rule('mention-spam') })
    expect(options.exemptRoles).toEqual(expect.arrayContaining(['staff', 'admin', 'exempt']))
  })

  test('omits non-staff roles from exemptions', () => {
    const options = buildAutoModRule({ ...base, spec: rule('slurs') })
    expect((options.exemptRoles as string[]).length).toBe(3)
  })

  test('drops timeout actions when the bot cannot time out members', () => {
    const options = buildAutoModRule({ ...base, canTimeout: false, spec: rule('scam-phrases') })
    expect(options.actions.some((action) => action.type === AutoModerationActionType.Timeout)).toBe(false)
    expect(options.actions.some((action) => action.type === AutoModerationActionType.SendAlertMessage)).toBe(true)
  })
})

describe('AutoMod rule matching', () => {
  const spam = { id: '1', name: 'Old Name · Spam' }

  test('builds the guild-prefixed name', () => {
    expect(autoModRuleName('Test Guild', 'Spam')).toBe('Test Guild · Spam')
  })

  test('keeps the rule name when the guild name is long', () => {
    const name = autoModRuleName('G'.repeat(120), 'Security vocabulary')
    expect(name.length).toBeLessThanOrEqual(100)
    expect(name.endsWith(' · Security vocabulary')).toBe(true)
  })

  test('finds a rule by exact name', () => {
    const found = findAutoModRule([{ id: '1', name: 'Test Guild · Spam' }], { guildName: 'Test Guild', name: 'Spam' })
    expect(found?.id).toBe('1')
  })

  test('finds the managed rule after a guild rename instead of duplicating it', () => {
    const found = findAutoModRule([spam], { guildName: 'New Name', name: 'Spam' })
    expect(found?.id).toBe('1')
  })

  test('prefers the stored rule ID over a same-named duplicate', () => {
    const rules = [
      { id: 'old', name: 'Old Name · Spam' },
      { id: 'stored', name: 'Test Guild · Spam' },
    ]
    const found = findAutoModRule(rules, { guildName: 'Test Guild', name: 'Spam', storedId: 'stored' })
    expect(found?.id).toBe('stored')
  })

  test('ignores a different rule whose name merely ends the same', () => {
    const rules = [{ id: '2', name: 'Test Guild · Mention Spam' }]
    expect(findAutoModRule(rules, { guildName: 'Test Guild', name: 'Spam' })).toBeUndefined()
  })

  test('returns every copy of a managed rule', () => {
    const rules = [
      { id: '1', name: 'Old Name · Spam' },
      { id: '2', name: 'New Name · Spam' },
      { id: '3', name: 'New Name · Mention Spam' },
    ]
    expect(duplicateAutoModRules(rules, 'Spam').map((rule) => rule.id)).toEqual(['1', '2'])
  })
})
