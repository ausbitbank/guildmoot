import {
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  PermissionFlagsBits,
  type Guild,
} from 'discord.js'
import { autoModRuleName, duplicateAutoModRules, findAutoModRule } from '../automod'
import type { AutoModRuleSpec } from '../types'
import type { SetupContext } from './context'
import { staffRoleIds } from './roles'

export function buildAutoModRule(input: {
  spec: AutoModRuleSpec
  guildName: string
  modlogId?: string
  staffRoleIds: readonly string[]
  adminRoleIds: readonly string[]
  exemptRoleIds: readonly string[]
  exemptChannelIds?: readonly string[]
  canTimeout: boolean
}): Parameters<Guild['autoModerationRules']['create']>[0] {
  const { spec } = input
  const triggerMap: Record<AutoModRuleSpec['trigger'], AutoModerationRuleTriggerType> = {
    spam: AutoModerationRuleTriggerType.Spam,
    'mention-spam': AutoModerationRuleTriggerType.MentionSpam,
    'keyword-preset': AutoModerationRuleTriggerType.KeywordPreset,
    keyword: AutoModerationRuleTriggerType.Keyword,
    'member-profile': AutoModerationRuleTriggerType.MemberProfile,
  }
  const presetMap: Record<string, AutoModerationRuleKeywordPresetType> = {
    profanity: AutoModerationRuleKeywordPresetType.Profanity,
    'sexual-content': AutoModerationRuleKeywordPresetType.SexualContent,
    slurs: AutoModerationRuleKeywordPresetType.Slurs,
  }
  const actions: {
    type: AutoModerationActionType
    metadata?: { customMessage?: string; channel?: string; durationSeconds?: number }
  }[] = []
  for (const action of spec.actions) {
    if (action === 'block') {
      actions.push({
        type: AutoModerationActionType.BlockMessage,
        metadata: { customMessage: spec.customMessage ?? 'That message is not allowed here.' },
      })
    } else if (action === 'alert' && input.modlogId) {
      actions.push({
        type: AutoModerationActionType.SendAlertMessage,
        metadata: { channel: input.modlogId },
      })
    } else if (action === 'timeout' && input.canTimeout) {
      actions.push({
        type: AutoModerationActionType.Timeout,
        metadata: { durationSeconds: spec.timeoutSeconds ?? 600 },
      })
    } else if (action === 'block-member-interaction') {
      actions.push({ type: AutoModerationActionType.BlockMemberInteraction })
    }
  }

  const triggerMetadata: Record<string, unknown> = {}
  if (spec.trigger === 'mention-spam') {
    triggerMetadata.mentionTotalLimit = spec.mentionLimit ?? 5
    triggerMetadata.mentionRaidProtectionEnabled = spec.raidProtection ?? true
  } else if (spec.trigger === 'keyword-preset') {
    triggerMetadata.presets = (spec.presets ?? []).map((name) => presetMap[name]).filter(Boolean)
  } else if (spec.trigger === 'keyword' || spec.trigger === 'member-profile') {
    if (spec.keywords?.length) triggerMetadata.keywordFilter = spec.keywords
    if (spec.regexes?.length) triggerMetadata.regexPatterns = spec.regexes
  }

  const exemptRoles = [...new Set([...input.staffRoleIds, ...input.adminRoleIds, ...input.exemptRoleIds])].filter(
    Boolean,
  )

  return {
    name: autoModRuleName(input.guildName, spec.name),
    eventType:
      spec.trigger === 'member-profile'
        ? AutoModerationRuleEventType.MemberUpdate
        : AutoModerationRuleEventType.MessageSend,
    triggerType: triggerMap[spec.trigger],
    triggerMetadata,
    actions,
    exemptRoles,
    exemptChannels: [...new Set(input.exemptChannelIds ?? [])].filter(Boolean),
    enabled: spec.enabled !== false,
    reason: 'Guildmoot moderation policy',
  } as Parameters<Guild['autoModerationRules']['create']>[0]
}

export async function setupAutoModeration(ctx: SetupContext, guild: Guild, warnings: string[]): Promise<string[]> {
  if (!ctx.config.moderationEnabled || !ctx.loaded.preset.automod.enabled) return []
  const me = guild.members.me ?? (await guild.members.fetchMe())
  if (!me.permissions.has(PermissionFlagsBits.ManageGuild)) {
    warnings.push('AutoMod and guild safety settings were skipped: grant Manage Server and rerun setup.')
    return []
  }

  const modlogId = ctx.loaded.preset.automod.modlogChannel
    ? ctx.store.managed('channel', ctx.loaded.preset.automod.modlogChannel)
    : undefined
  const staffIds = await staffRoleIds(ctx)
  const adminRoleIds = guild.roles.cache
    .filter(
      (role) =>
        role.permissions.has(PermissionFlagsBits.Administrator) ||
        role.permissions.has(PermissionFlagsBits.ManageGuild),
    )
    .map((role) => role.id)
  const canTimeout = me.permissions.has(PermissionFlagsBits.ModerateMembers)
  const existingRules = await guild.autoModerationRules.fetch().catch(() => null)
  const results: string[] = []

  for (const spec of ctx.loaded.preset.automod.rules) {
    const exemptRoleIds = (spec.exemptRoles ?? [])
      .map((key) => ctx.store.managed('role', key))
      .filter((id): id is string => Boolean(id))
    const exemptChannelIds = (spec.exemptChannels ?? [])
      .map((key) => ctx.store.managed('channel', key))
      .filter((id): id is string => Boolean(id))
    const options = buildAutoModRule({
      spec,
      guildName: guild.name,
      modlogId,
      staffRoleIds: staffIds,
      adminRoleIds,
      exemptRoleIds,
      exemptChannelIds,
      canTimeout,
    })
    if (options.actions.length === 0) {
      warnings.push(`AutoMod rule "${spec.name}" was skipped because no supported actions were available.`)
      continue
    }
    try {
      const existing = findAutoModRule(existingRules, {
        guildName: guild.name,
        name: spec.name,
        storedId: ctx.store.managed('automod', spec.key),
      })
      if (existing) {
        const copies = duplicateAutoModRules(existingRules, spec.name)
        if (copies.length > 1) {
          warnings.push(
            `${copies.length} AutoMod rules match "${spec.name}"; updating "${existing.name}" and leaving the rest. Remove the extra rules manually.`,
          )
        }
        await existing.edit(options)
        ctx.store.setManaged('automod', spec.key, existing.id)
        results.push(`updated:${options.name}`)
      } else {
        const created = await guild.autoModerationRules.create(options)
        if (created?.id) ctx.store.setManaged('automod', spec.key, created.id)
        results.push(`created:${options.name}`)
      }
    } catch (error) {
      const code = (error as { code?: number }).code
      if (
        spec.trigger === 'member-profile' &&
        (code === 50001 || code === 50013) &&
        !guild.features.includes('COMMUNITY')
      ) {
        warnings.push(`AutoMod rule "${spec.name}" needs Community: enable it in Server Settings and rerun setup.`)
      } else {
        warnings.push(`AutoMod rule "${spec.name}" failed: ${String(error)}`)
      }
    }
  }

  const verification = {
    none: GuildVerificationLevel.None,
    low: GuildVerificationLevel.Low,
    medium: GuildVerificationLevel.Medium,
    high: GuildVerificationLevel.High,
    highest: GuildVerificationLevel.VeryHigh,
  }[ctx.loaded.preset.server?.verificationLevel ?? 'medium']
  const explicit = {
    disabled: GuildExplicitContentFilter.Disabled,
    members_without_roles: GuildExplicitContentFilter.MembersWithoutRoles,
    all_members: GuildExplicitContentFilter.AllMembers,
  }[ctx.loaded.preset.server?.explicitContentFilter ?? 'all_members']

  await guild.setVerificationLevel(verification, 'Guildmoot moderation policy').catch((error: unknown) => {
    warnings.push(`Could not set verification level: ${String(error)}`)
  })
  await guild.setExplicitContentFilter(explicit, 'Guildmoot moderation policy').catch((error: unknown) => {
    warnings.push(`Could not set explicit-content filter: ${String(error)}`)
  })
  results.push(`verification:${ctx.loaded.preset.server?.verificationLevel ?? 'medium'}`)
  results.push(`explicit-filter:${ctx.loaded.preset.server?.explicitContentFilter ?? 'all_members'}`)
  return results
}
