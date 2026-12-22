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
import { isPlannedId, managed, plannedId, remember } from './state'

type AutoModOptions = Parameters<Guild['autoModerationRules']['create']>[0]

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function sortedStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => String(item)).sort()
}

function idList(value: unknown): string[] {
  if (!value) return []
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item
        const info = record(item)
        return typeof info.id === 'string' ? info.id : ''
      })
      .filter(Boolean)
      .sort()
  }
  if (typeof value === 'object') {
    const info = record(value)
    if (typeof info.keys === 'function') {
      const keys = (info.keys as () => Iterable<string>)()
      return [...keys].map(String).sort()
    }
    return Object.keys(info).sort()
  }
  return []
}

function normalizedActions(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      const action = record(item)
      const metadata = record(action.metadata)
      return {
        type: Number(action.type ?? 0),
        customMessage: String(metadata.customMessage ?? metadata.custom_message ?? ''),
        channel: String(metadata.channel ?? metadata.channelId ?? metadata.channel_id ?? ''),
        durationSeconds: Number(metadata.durationSeconds ?? metadata.duration_seconds ?? 0),
      }
    })
    .sort((a, b) => a.type - b.type || a.channel.localeCompare(b.channel))
    .map((action) => JSON.stringify(action))
}

function normalizedTriggerMetadata(value: unknown): string {
  const metadata = record(value)
  return JSON.stringify({
    mentionTotalLimit: Number(metadata.mentionTotalLimit ?? metadata.mention_total_limit ?? 0),
    mentionRaidProtectionEnabled: Boolean(
      metadata.mentionRaidProtectionEnabled ?? metadata.mention_raid_protection_enabled ?? false,
    ),
    presets: sortedStrings(metadata.presets),
    keywordFilter: sortedStrings(metadata.keywordFilter ?? metadata.keyword_filter),
    regexPatterns: sortedStrings(metadata.regexPatterns ?? metadata.regex_patterns),
  })
}

/**
 * Compares a live AutoMod rule with the options setup would write. Fields the
 * live object does not expose (for example a minimal test fake) fall back to
 * the API defaults so real Discord objects compare cleanly.
 */
export function autoModRuleDrift(existing: unknown, wanted: AutoModOptions): string[] {
  const live = record(existing)
  const fields: string[] = []
  if (typeof live.name === 'string' && live.name !== wanted.name) fields.push('name')
  if (typeof live.enabled === 'boolean' && live.enabled !== wanted.enabled) fields.push('enabled')
  if (typeof live.eventType === 'number' && live.eventType !== wanted.eventType) fields.push('event type')
  if (typeof live.triggerType === 'number' && live.triggerType !== wanted.triggerType) fields.push('trigger')
  if (live.triggerMetadata !== undefined) {
    if (normalizedTriggerMetadata(live.triggerMetadata) !== normalizedTriggerMetadata(wanted.triggerMetadata)) {
      fields.push('trigger metadata')
    }
  }
  if (live.actions !== undefined) {
    if (normalizedActions(live.actions).join('|') !== normalizedActions(wanted.actions).join('|')) {
      fields.push('actions')
    }
  }
  if (live.exemptRoles !== undefined) {
    if (idList(live.exemptRoles).join(',') !== idList(wanted.exemptRoles).join(',')) fields.push('exempt roles')
  }
  if (live.exemptChannels !== undefined) {
    if (idList(live.exemptChannels).join(',') !== idList(wanted.exemptChannels).join(','))
      fieldPush(fields, 'exempt channels')
  }
  return fields
}

function fieldPush(fields: string[], name: string): void {
  fields.push(name)
}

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
    ? managed(ctx, 'channel', ctx.loaded.preset.automod.modlogChannel)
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
      .map((key) => managed(ctx, 'role', key))
      .filter((id): id is string => Boolean(id) && !isPlannedId(id))
    const exemptChannelIds = (spec.exemptChannels ?? [])
      .map((key) => managed(ctx, 'channel', key))
      .filter((id): id is string => Boolean(id) && !isPlannedId(id))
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
        const drift = autoModRuleDrift(existing, options)
        if (drift.length > 0) {
          if (!ctx.dryRun) {
            await existing.edit(options)
            ctx.updated.push(`automod:${spec.name}`)
          } else {
            ctx.updated.push(`automod:${spec.name}`)
          }
          remember(ctx, 'automod', spec.key, existing.id)
          results.push(`updated:${options.name}`)
        } else {
          remember(ctx, 'automod', spec.key, existing.id)
          ctx.reused.push(`automod:${spec.name}`)
          results.push(`unchanged:${options.name}`)
        }
      } else if (ctx.dryRun) {
        remember(ctx, 'automod', spec.key, plannedId('automod', spec.key))
        ctx.created.push(`automod:${spec.name}`)
        results.push(`created:${options.name}`)
      } else {
        const created = await guild.autoModerationRules.create(options)
        if (created?.id) remember(ctx, 'automod', spec.key, created.id)
        ctx.created.push(`automod:${spec.name}`)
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

  const liveVerification = guild.verificationLevel as number | undefined
  const liveExplicit = guild.explicitContentFilter as number | undefined
  if (liveVerification !== undefined && liveVerification !== verification) {
    if (!ctx.dryRun) {
      await guild.setVerificationLevel(verification, 'Guildmoot moderation policy').catch((error: unknown) => {
        warnings.push(`Could not set verification level: ${String(error)}`)
      })
    }
    ctx.updated.push('guild:verification-level')
  } else if (liveVerification === undefined && !ctx.dryRun) {
    await guild.setVerificationLevel(verification, 'Guildmoot moderation policy').catch((error: unknown) => {
      warnings.push(`Could not set verification level: ${String(error)}`)
    })
  }
  if (liveExplicit !== undefined && liveExplicit !== explicit) {
    if (!ctx.dryRun) {
      await guild.setExplicitContentFilter(explicit, 'Guildmoot moderation policy').catch((error: unknown) => {
        warnings.push(`Could not set explicit-content filter: ${String(error)}`)
      })
    }
    ctx.updated.push('guild:explicit-content-filter')
  } else if (liveExplicit === undefined && !ctx.dryRun) {
    await guild.setExplicitContentFilter(explicit, 'Guildmoot moderation policy').catch((error: unknown) => {
      warnings.push(`Could not set explicit-content filter: ${String(error)}`)
    })
  }
  results.push(`verification:${ctx.loaded.preset.server?.verificationLevel ?? 'medium'}`)
  results.push(`explicit-filter:${ctx.loaded.preset.server?.explicitContentFilter ?? 'all_members'}`)
  return results
}
