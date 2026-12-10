import {
  ActionRowBuilder,
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleKeywordPresetType,
  AutoModerationRuleTriggerType,
  ChannelType,
  EmbedBuilder,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type CategoryChannel,
  type Client,
  type ForumChannel,
  type Guild,
  type GuildBasedChannel,
  type GuildChannel,
  type NewsChannel,
  type OverwriteResolvable,
  type Role,
  type TextChannel,
  type WelcomeChannelData,
} from 'discord.js'
import { autoModRuleName, duplicateAutoModRules, findAutoModRule } from './automod'
import type { Config } from './config'
import type { Logger } from './logger'
import { permissionBits, channelOverwrites, staffOverwrites, colorToInt, CHANNEL_TYPES, compatibleType, desiredRolePositions, stripMemberBits, MEMBER_BITS_TO_REMOVE } from './permissions'
import type { LoadedPreset } from './preset'
import type { Store } from './store'
import type { AutoModRuleSpec, CategorySpec, ChannelSpec, MenuKind, Preset, RoleSpec } from './types'
import { linkChannels, placeholdersIn, titleFromMarkdown, truncate } from './util/text'

export class SetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SetupError'
  }
}

export interface SetupResult {
  created: string[]
  reused: string[]
  warnings: string[]
  categories: Record<string, string>
  channels: Record<string, string>
  roles: Record<string, string>
  autoModRules: string[]
  roleMenuMessageIds: Record<string, string>
}

function isText(channel: GuildBasedChannel | null | undefined): channel is TextChannel | NewsChannel {
  return Boolean(channel && (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement))
}

function isForum(channel: GuildBasedChannel | null | undefined): channel is ForumChannel {
  return Boolean(channel && channel.type === ChannelType.GuildForum)
}

/**
 * Forum tags are additive on an existing channel. Discord caps a forum at 20
 * tags, so this reports tags that could not be added rather than throwing.
 */
export function mergeForumTags(
  existing: readonly { id?: string; name: string }[],
  wanted: readonly string[],
  limit = 20,
): { added: string[]; skipped: string[] } {
  const have = new Set(existing.map((tag) => tag.name.toLowerCase()))
  const added: string[] = []
  const skipped: string[] = []
  for (const name of wanted) {
    if (have.has(name.toLowerCase())) continue
    if (existing.length + added.length >= limit) {
      skipped.push(name)
      continue
    }
    added.push(name)
    have.add(name.toLowerCase())
  }
  return { added, skipped }
}

async function fetchChannel(guild: Guild, id: string): Promise<GuildBasedChannel | null> {
  return guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null))
}

/**
 * Channels a member will not see in their sidebar because Community Onboarding
 * never assigned them. Discord gives every member a personalised channel list;
 * ViewChannel alone does not put a channel in it.
 */
export function onboardingGaps(preset: Preset): { roleMenuHidden: boolean; channels: string[] } {
  const native = preset.onboarding.nativeOnboarding
  if (!native?.enabled) return { roleMenuHidden: false, channels: [] }
  const assigned = new Set<string>([
    ...(native.defaultChannels ?? []),
    ...(native.options ?? []).flatMap((option) => option.channels ?? []),
  ])
  const honeypot = preset.automod.honeypotChannel
  const channels = preset.channels
    .filter(
      (channel) =>
        channel.access !== 'staff' &&
        channel.key !== honeypot &&
        channel.key !== preset.onboarding.roleMenuChannel &&
        !assigned.has(channel.key),
    )
    .map((channel) => channel.name)
  return { roleMenuHidden: !assigned.has(preset.onboarding.roleMenuChannel), channels }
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
  const actions: any[] = []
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

  const exemptRoles = [...new Set([...input.staffRoleIds, ...input.adminRoleIds, ...input.exemptRoleIds])].filter(Boolean)

  return {
    name: autoModRuleName(input.guildName, spec.name),
    eventType:
      spec.trigger === 'member-profile' ? AutoModerationRuleEventType.MemberUpdate : AutoModerationRuleEventType.MessageSend,
    triggerType: triggerMap[spec.trigger],
    triggerMetadata,
    actions,
    exemptRoles,
    exemptChannels: [...new Set(input.exemptChannelIds ?? [])].filter(Boolean),
    enabled: spec.enabled !== false,
    reason: 'Guildmoot moderation policy',
  } as Parameters<Guild['autoModerationRules']['create']>[0]
}

export class SetupService {
  private canMentionEveryone = true

  constructor(
    private readonly client: Client,
    private readonly config: Config,
    private readonly loaded: LoadedPreset,
    private readonly store: Store,
    private readonly log: Logger,
  ) {}

  private get preset() {
    return this.loaded.preset
  }

  private async staffRoleIds(): Promise<string[]> {
    const ids: string[] = []
    for (const role of this.preset.roles) {
      if (role.kind !== 'staff') continue
      const id = this.store.managed('role', role.key)
      if (id) ids.push(id)
    }
    return ids
  }

  private async memberRoleId(roleKey: string | undefined): Promise<string | undefined> {
    return roleKey ? this.store.managed('role', roleKey) : undefined
  }

  private async ensureRole(
    guild: Guild,
    spec: RoleSpec,
    created: string[],
    reused: string[],
    warnings: string[],
  ): Promise<string> {
    const me = guild.members.me ?? (await guild.members.fetchMe())
    const table = PermissionFlagsBits as unknown as Record<string, bigint>
    const wantedPermissions = spec.permissions ?? []
    const allowed = wantedPermissions.filter((name) => {
      const bit = table[name]
      if (bit === undefined) {
        warnings.push(`Role "${spec.name}" uses unknown permission "${name}".`)
        return false
      }
      if (!me.permissions.has(bit)) {
        warnings.push(`Role "${spec.name}" is missing "${name}" because the bot does not have it.`)
        return false
      }
      return true
    })

    const envId = this.config.roleOverrides[spec.key]
    const candidates = [
      envId ? await guild.roles.fetch(envId).catch(() => null) : null,
      this.store.managed('role', spec.key) ? await guild.roles.fetch(this.store.managed('role', spec.key)!).catch(() => null) : null,
      guild.roles.cache.find((role) => role.name.toLowerCase() === spec.name.toLowerCase()) ?? null,
    ].filter((role): role is Role => Boolean(role))

    let role = candidates[0]
    if (role) {
      if (spec.updatePermissions && allowed.length > 0) {
        const wanted = permissionBits(allowed)
        if (role.permissions.bitfield !== wanted) {
          await role.setPermissions(wanted, 'Guildmoot setup').catch((error: unknown) => {
            warnings.push(`Could not update permissions on "${spec.name}": ${String(error)}`)
          })
        }
      }
      if (role.color !== colorToInt(spec.color)) {
        await role.setColor(colorToInt(spec.color), 'Guildmoot setup').catch(() => null)
      }
      if (role.mentionable !== (spec.mentionable ?? false)) {
        await role.setMentionable(spec.mentionable ?? false, 'Guildmoot setup').catch(() => null)
      }
      if (role.hoist !== (spec.hoist ?? false)) {
        await role.setHoist(spec.hoist ?? false, 'Guildmoot setup').catch(() => null)
      }
      this.store.setManaged('role', spec.key, role.id)
      reused.push(`role:${spec.name}`)
      return role.id
    }

    const bits = permissionBits(allowed)
    role = await guild.roles.create({
      name: spec.name,
      colors: { primaryColor: colorToInt(spec.color) },
      permissions: bits,
      mentionable: spec.mentionable ?? false,
      hoist: spec.hoist ?? false,
      reason: 'Guildmoot setup',
    })
    this.store.setManaged('role', spec.key, role.id)
    created.push(`role:${spec.name}`)
    return role.id
  }

  private async arrangeRoles(guild: Guild, warnings: string[]): Promise<void> {
    const me = guild.members.me ?? (await guild.members.fetchMe())
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      warnings.push('Role order was not normalised: grant Manage Roles and rerun setup.')
      return
    }
    const presetRoleIds = this.preset.roles
      .map((spec) => this.store.managed('role', spec.key))
      .filter((id): id is string => Boolean(id))
    if (presetRoleIds.length === 0) return
    const managed = new Set(presetRoleIds)
    const botId = me.roles.highest.id
    const otherRoleIds = [...guild.roles.cache.values()]
      .filter((role) => role.id !== guild.roles.everyone.id && role.id !== botId && !managed.has(role.id))
      .sort((a, b) => b.rawPosition - a.rawPosition)
      .map((role) => role.id)
    const wanted = desiredRolePositions({ presetRoleIds, otherRoleIds, botId })
    const stale = wanted.filter(({ id, position }) => guild.roles.cache.get(id)?.rawPosition !== position)
    if (stale.length === 0) return
    await guild.roles
      .setPositions(wanted.map(({ id, position }) => ({ role: id, position })))
      .catch((error: unknown) => {
        warnings.push(`Could not normalise role positions: ${String(error)}`)
      })
  }

  /**
   * Discord's default `@everyone` set now includes Pin Messages and Bypass
   * Slowmode. Both contradict the preset model, so setup narrows them. It never
   * adds a permission, and it only runs when moderation is enabled.
   */
  private async arrangeMemberPermissions(guild: Guild, warnings: string[]): Promise<void> {
    const everyone = guild.roles.everyone
    const current = everyone.permissions.bitfield
    const next = stripMemberBits(current)
    if (next === current) return
    const removed = MEMBER_BITS_TO_REMOVE.filter((bit) => (current & bit) !== 0n)
      .map((bit) => (bit === PermissionFlagsBits.PinMessages ? 'Pin Messages' : 'Bypass Slowmode'))
      .join(' and ')
    try {
      await everyone.setPermissions(next, 'Guildmoot moderation policy')
      this.log.info(`Removed ${removed} from @everyone`)
    } catch (error) {
      warnings.push(`Could not remove ${removed} from @everyone: ${String(error)}`)
    }
  }

  private async ensureCategory(
    guild: Guild,
    spec: CategorySpec,
    created: string[],
    reused: string[],
    warnings: string[],
  ): Promise<string> {
    const names = [spec.name, ...(spec.aliases ?? [])].map((name) => name.toLowerCase())
    const envId = this.config.channelOverrides[spec.key]
    const existing =
      (envId ? await fetchChannel(guild, envId) : null) ??
      (this.store.managed('category', spec.key) ? await fetchChannel(guild, this.store.managed('category', spec.key)!) : null) ??
      guild.channels.cache.find(
        (channel) => channel.type === ChannelType.GuildCategory && names.includes(channel.name.toLowerCase()),
      ) ??
      null

    if (existing) {
      if (existing.type !== ChannelType.GuildCategory) {
        warnings.push(`"${spec.name}" exists but is not a category; creating a new category.`)
      } else {
        if (existing.name !== spec.name) await existing.setName(spec.name, 'Guildmoot setup').catch(() => null)
        if (spec.staffOnly) {
          const staffRoleIds = await this.staffRoleIds()
          await existing.permissionOverwrites
            .set(
              staffOverwrites({
                everyoneId: guild.roles.everyone.id,
                botId: this.client.user!.id,
                staffRoleIds,
              }),
              'Guildmoot setup',
            )
            .catch(() => null)
        }
        this.store.setManaged('category', spec.key, existing.id)
        reused.push(`category:${spec.name}`)
        return existing.id
      }
    }

    const staffRoleIds = await this.staffRoleIds()
    const category = await guild.channels.create({
      name: spec.name,
      type: ChannelType.GuildCategory,
      permissionOverwrites: spec.staffOnly
        ? staffOverwrites({ everyoneId: guild.roles.everyone.id, botId: this.client.user!.id, staffRoleIds })
        : undefined,
      reason: 'Guildmoot setup',
    })
    this.store.setManaged('category', spec.key, category.id)
    created.push(`category:${spec.name}`)
    return category.id
  }

  private async channelOverwritesFor(guild: Guild, channel: ChannelSpec): Promise<OverwriteResolvable[]> {
    return channelOverwrites({
      everyoneId: guild.roles.everyone.id,
      botId: this.client.user!.id,
      access: channel.access,
      type: channel.type,
      staffRoleIds: await this.staffRoleIds(),
      memberRoleId: await this.memberRoleId(channel.memberRole),
      canMentionEveryone: this.canMentionEveryone,
    })
  }

  private async ensureChannel(
    guild: Guild,
    categoryId: string,
    spec: ChannelSpec,
    created: string[],
    reused: string[],
    warnings: string[],
  ): Promise<string> {
    const community = guild.features.includes('COMMUNITY')
    const wantedType = (spec.type === 'forum' || spec.type === 'announcement') && !community ? 'text' : spec.type
    const envId = this.config.channelOverrides[spec.key]
    const storedId = this.store.managed('channel', spec.key)
    let existing = envId
      ? await fetchChannel(guild, envId)
      : storedId
        ? await fetchChannel(guild, storedId)
        : null

    if (existing && !compatibleType(existing.type, spec.type)) {
      warnings.push(`Channel #${spec.name} exists but has type ${existing.type}; creating a compatible channel instead.`)
      existing = null
    }
    if (
      existing &&
      community &&
      existing.type === ChannelType.GuildText &&
      (spec.type === 'forum' || spec.type === 'announcement')
    ) {
      warnings.push(
        `#${spec.name} is still a text fallback from a Community-off install; delete the channel and rerun setup to create a ${spec.type}.`,
      )
    }
    if (!existing) {
      existing =
        guild.channels.cache.find(
          (channel) => channel.name.toLowerCase() === spec.name.toLowerCase() && compatibleType(channel.type, spec.type),
        ) ?? null
    }

    if (existing) {
      const anyChannel = existing as any
      if (!envId && existing.name !== spec.name && typeof anyChannel.setName === 'function') {
        await anyChannel.setName(spec.name, 'Guildmoot setup').catch(() => null)
      }
      if (typeof anyChannel.setParent === 'function') {
        await anyChannel.setParent(categoryId, { lockPermissions: false }).catch(() => null)
      }
      if (typeof anyChannel.permissionOverwrites?.set === 'function') {
        await anyChannel.permissionOverwrites
          .set(await this.channelOverwritesFor(guild, spec), 'Guildmoot setup')
          .catch((error: unknown) => warnings.push(`Could not update permissions on #${spec.name}: ${String(error)}`))
      }
      if (spec.topic && typeof anyChannel.setTopic === 'function' && spec.type !== 'voice') {
        await anyChannel.setTopic(spec.topic, 'Guildmoot setup').catch(() => null)
      }
      if (spec.slowmodeSeconds !== undefined && typeof anyChannel.setRateLimitPerUser === 'function') {
        await anyChannel.setRateLimitPerUser(spec.slowmodeSeconds, 'Guildmoot setup').catch(() => null)
      }
      if (spec.forumTags?.length && existing.type === ChannelType.GuildForum) {
        const forum = existing as ForumChannel
        const { added, skipped } = mergeForumTags(forum.availableTags, spec.forumTags)
        if (added.length > 0) {
          await forum
            .setAvailableTags(
              [
                ...forum.availableTags.map((tag) => ({
                  id: tag.id,
                  name: tag.name,
                  moderated: tag.moderated,
                  emoji: tag.emoji ?? undefined,
                })),
                ...added.map((name) => ({ name })),
              ],
              'Guildmoot setup',
            )
            .catch((error: unknown) => warnings.push(`Could not add forum tags to #${spec.name}: ${String(error)}`))
        }
        if (skipped.length > 0) {
          warnings.push(`#${spec.name} is at Discord's 20-tag limit; missing tags: ${skipped.join(', ')}.`)
        }
      }
      if (spec.type === 'announcement' && existing.type === ChannelType.GuildText) {
        warnings.push(`#${spec.name} is a text channel. Enable Community and convert it to an announcement channel for crossposts.`)
      }
      if (spec.type === 'forum' && existing.type === ChannelType.GuildText) {
        warnings.push(`#${spec.name} is a text channel. Enable Community and recreate it as a forum to get tags.`)
      }
      this.store.setManaged('channel', spec.key, existing.id)
      reused.push(`channel:${spec.name}`)
      return existing.id
    }

    if (wantedType !== spec.type) {
      warnings.push(`Created #${spec.name} as text because the server is not a Community server.`)
    }
    const options: Record<string, unknown> = {
      name: spec.name,
      parent: categoryId,
      permissionOverwrites: await this.channelOverwritesFor(guild, spec),
      reason: 'Guildmoot setup',
      type: CHANNEL_TYPES[wantedType],
    }
    if (spec.topic && wantedType !== 'voice') options.topic = spec.topic
    if (wantedType === 'forum' && spec.forumTags?.length) {
      options.availableTags = spec.forumTags.map((name) => ({ name }))
    }

    let channel: GuildBasedChannel
    try {
      channel = await guild.channels.create(options as any)
    } catch (error) {
      if (spec.type === 'announcement' || spec.type === 'forum') {
        warnings.push(`Could not create #${spec.name} as ${spec.type}; falling back to text (${String(error)}).`)
        channel = await guild.channels.create({ ...options, type: ChannelType.GuildText } as any)
      } else {
        throw new SetupError(`Could not create #${spec.name}: ${String(error)}`)
      }
    }
    this.store.setManaged('channel', spec.key, channel.id)
    created.push(`channel:${spec.name}`)
    return channel.id
  }

  private channelNameMap(): Map<string, string> {
    const map = new Map<string, string>()
    for (const [key, id] of this.store.managedIds('channel')) {
      const spec = this.loaded.channels.get(key)
      if (spec) map.set(spec.name, id)
    }
    return map
  }

  private async starterContent(
    channel: GuildBasedChannel,
    spec: ChannelSpec,
    copyKey: string,
    warnings: string[],
  ): Promise<void> {
    const raw = this.loaded.copy.get(copyKey)
    if (!raw) return
    const content = linkChannels(raw, this.channelNameMap()).trim()
    if (content.length > 1900) warnings.push(`Starter copy "${copyKey}" is longer than 1900 characters; it will be truncated.`)
    const body = truncate(content, 1900)
    for (const placeholder of placeholdersIn(content)) {
      warnings.push(`Starter copy "${copyKey}" still contains the placeholder [${placeholder}].`)
    }

    const storeKey = `${spec.key}:${copyKey}`
    const existingId = this.store.managed('starter', storeKey)

    if (isText(channel)) {
      const existing = existingId ? await channel.messages.fetch(existingId).catch(() => null) : null
      if (existing) {
        await existing.edit({ content: body }).catch(() => null)
        await existing.pin().catch(() => warnings.push(`Could not pin #${spec.name}; grant Pin Messages.`))
        this.store.setManaged('starter', storeKey, existing.id)
        return
      }
      const message = await channel.send({ content: body, allowedMentions: { parse: [] } })
      await message.pin().catch(() => warnings.push(`Could not pin #${spec.name}; grant Pin Messages.`))
      this.store.setManaged('starter', storeKey, message.id)
      return
    }

    if (isForum(channel)) {
      const existing = existingId ? await channel.threads.fetch(existingId).catch(() => null) : null
      if (existing) {
        const starter = await existing.fetchStarterMessage().catch(() => null)
        if (starter) await starter.edit({ content: body }).catch(() => null)
        this.store.setManaged('starter', storeKey, existing.id)
        return
      }
      const thread = await channel.threads.create({
        name: titleFromMarkdown(content, copyKey),
        message: { content: body },
        reason: 'Guildmoot starter content',
      })
      this.store.setManaged('starter', storeKey, thread.id)
      return
    }

    warnings.push(`#${spec.name} cannot hold starter content (type ${channel.type}).`)
  }

  private async postStarterContent(guild: Guild, warnings: string[]): Promise<void> {
    for (const spec of this.preset.channels) {
      if (!spec.starters?.length) continue
      const channelId = this.store.managed('channel', spec.key)
      if (!channelId) continue
      const channel = await fetchChannel(guild, channelId)
      if (!channel) continue
      for (const copyKey of spec.starters) {
        await this.starterContent(channel, spec, copyKey, warnings)
      }
    }
  }

  private async arrangeCategories(guild: Guild, warnings: string[]): Promise<void> {
    for (const [index, spec] of this.preset.categories.entries()) {
      const id = this.store.managed('category', spec.key)
      const category = id ? guild.channels.cache.get(id) : undefined
      if (category && category.type === ChannelType.GuildCategory) {
        const categoryChannel = category as CategoryChannel
        if (categoryChannel.position === index) continue
        await categoryChannel.setPosition(index, { reason: 'Guildmoot layout' }).catch((error: unknown) => {
          warnings.push(`Could not order category ${spec.name}: ${String(error)}`)
        })
      }
    }
  }

  private async arrangeChannels(guild: Guild, warnings: string[]): Promise<void> {
    for (const category of this.preset.categories) {
      const specs = this.preset.channels.filter((channel) => channel.category === category.key)
      for (const [index, spec] of specs.entries()) {
        const id = this.store.managed('channel', spec.key)
        const channel = id ? guild.channels.cache.get(id) : undefined
        if (channel && 'setPosition' in channel) {
          const guildChannel = channel as GuildChannel
          if (guildChannel.position === index) continue
          await guildChannel.setPosition(index, { reason: 'Guildmoot layout' }).catch((error: unknown) => {
            warnings.push(`Could not order #${spec.name}: ${String(error)}`)
          })
        }
      }
    }
  }

  private async setupOnboarding(guild: Guild, warnings: string[]): Promise<void> {
    const screen = this.preset.onboarding.welcomeScreen
    if (screen) {
      const welcomeChannels: WelcomeChannelData[] = []
      for (const entry of screen.channels) {
        const id = this.store.managed('channel', entry.channel)
        if (!id) {
          warnings.push(`Welcome screen channel "${entry.channel}" was not created.`)
          continue
        }
        welcomeChannels.push({ channel: id, description: entry.description, emoji: entry.emoji })
      }
      if (welcomeChannels.length > 0) {
        await guild
          .editWelcomeScreen({
            enabled: true,
            description: screen.description,
            welcomeChannels,
          })
          .catch((error: unknown) => {
            warnings.push(`Could not configure the welcome screen: ${String(error)}`)
          })
      }
    } else if (this.preset.server?.welcomeScreen) {
      const fallback = [
        ['welcome', 'Start here', '👋'],
        ['rules', 'Read the rules', '📜'],
        ['general', 'Say hello', '💬'],
        ['help', 'Ask for help', '🛟'],
        ['suggestions', 'Suggest an idea', '💡'],
      ] as const
      const welcomeChannels: WelcomeChannelData[] = []
      for (const [key, description, emoji] of fallback) {
        const id = this.store.managed('channel', key)
        if (id) welcomeChannels.push({ channel: id, description, emoji })
      }
      if (welcomeChannels.length > 0) {
        await guild
          .editWelcomeScreen({
            enabled: true,
            description: truncate(this.preset.server?.description ?? this.preset.description, 140),
            welcomeChannels,
          })
          .catch((error: unknown) => {
            warnings.push(`Could not configure the welcome screen: ${String(error)}`)
          })
      }
    }

    const native = this.preset.onboarding.nativeOnboarding
    if (!native) return
    if (!native.enabled) {
      await guild.editOnboarding({ enabled: false }).catch(() => null)
      return
    }
    const defaultChannels = (native.defaultChannels ?? [])
      .map((key) => this.store.managed('channel', key))
      .filter((id): id is string => Boolean(id))
    const options = native.options.map((option) => ({
      title: option.title,
      description: option.description,
      emoji: option.emoji,
      roles: (option.roles ?? [])
        .map((key) => this.store.managed('role', key))
        .filter((id): id is string => Boolean(id)),
      channels: (option.channels ?? [])
        .map((key) => this.store.managed('channel', key))
        .filter((id): id is string => Boolean(id)),
    }))
    if (defaultChannels.length < 7) {
      warnings.push('Native onboarding needs at least 7 default channels; skipped.')
      return
    }
    await guild
      .editOnboarding({
        enabled: true,
        mode: 0 as never,
        defaultChannels,
        prompts: [
          {
            title: native.promptTitle,
            required: native.required ?? false,
            singleSelect: false,
            inOnboarding: true,
            options,
          },
        ],
      })
      .catch((error: unknown) => {
        warnings.push(`Could not configure native onboarding: ${String(error)}`)
      })
  }

  private async setupAutoModeration(guild: Guild, warnings: string[]): Promise<string[]> {
    if (!this.config.moderationEnabled || !this.preset.automod.enabled) return []
    const me = guild.members.me ?? (await guild.members.fetchMe())
    if (!me.permissions.has(PermissionFlagsBits.ManageGuild)) {
      warnings.push('AutoMod and guild safety settings were skipped: grant Manage Server and rerun setup.')
      return []
    }

    const modlogId = this.preset.automod.modlogChannel
      ? this.store.managed('channel', this.preset.automod.modlogChannel)
      : undefined
    const staffRoleIds = await this.staffRoleIds()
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

    for (const spec of this.preset.automod.rules) {
      const exemptRoleIds = (spec.exemptRoles ?? [])
        .map((key) => this.store.managed('role', key))
        .filter((id): id is string => Boolean(id))
      const exemptChannelIds = (spec.exemptChannels ?? [])
        .map((key) => this.store.managed('channel', key))
        .filter((id): id is string => Boolean(id))
      const options = buildAutoModRule({
        spec,
        guildName: guild.name,
        modlogId,
        staffRoleIds,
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
          storedId: this.store.managed('automod', spec.key),
        })
        if (existing) {
          const copies = duplicateAutoModRules(existingRules, spec.name)
          if (copies.length > 1) {
            warnings.push(
              `${copies.length} AutoMod rules match "${spec.name}"; updating "${existing.name}" and leaving the rest. Remove the extra rules manually.`,
            )
          }
          await existing.edit(options as any)
          this.store.setManaged('automod', spec.key, existing.id)
          results.push(`updated:${options.name}`)
        } else {
          const created = await guild.autoModerationRules.create(options as any)
          if (created?.id) this.store.setManaged('automod', spec.key, created.id)
          results.push(`created:${options.name}`)
        }
      } catch (error) {
        const code = (error as { code?: number }).code
        if (spec.trigger === 'member-profile' && (code === 50001 || code === 50013) && !guild.features.includes('COMMUNITY')) {
          warnings.push(
            `AutoMod rule "${spec.name}" needs Community: enable it in Server Settings and rerun setup.`,
          )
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
    }[this.preset.server?.verificationLevel ?? 'medium']
    const explicit = {
      disabled: GuildExplicitContentFilter.Disabled,
      members_without_roles: GuildExplicitContentFilter.MembersWithoutRoles,
      all_members: GuildExplicitContentFilter.AllMembers,
    }[this.preset.server?.explicitContentFilter ?? 'all_members']

    await guild.setVerificationLevel(verification, 'Guildmoot moderation policy').catch((error: unknown) => {
      warnings.push(`Could not set verification level: ${String(error)}`)
    })
    await guild.setExplicitContentFilter(explicit, 'Guildmoot moderation policy').catch((error: unknown) => {
      warnings.push(`Could not set explicit-content filter: ${String(error)}`)
    })
    results.push(`verification:${this.preset.server?.verificationLevel ?? 'medium'}`)
    results.push(`explicit-filter:${this.preset.server?.explicitContentFilter ?? 'all_members'}`)
    return results
  }

  async postRoleMenus(guild: Guild, warnings: string[] = []): Promise<Record<string, string>> {
    const channelKey = this.preset.onboarding.roleMenuChannel
    const channelId = this.store.managed('channel', channelKey)
    if (!channelId) return {}
    const channel = await fetchChannel(guild, channelId)
    if (!isText(channel)) {
      warnings.push(`Role menu channel #${channelKey} is not a text or announcement channel.`)
      return {}
    }
    const result: Record<string, string> = {}
    const menus: { kind: MenuKind; enabled: boolean; title: string; description: string }[] = [
      {
        kind: 'ping',
        enabled: this.preset.onboarding.pingMenu !== false,
        title: 'Ping roles',
        description: 'Choose the pings you want. You can change this at any time by using this menu again.',
      },
      {
        kind: 'interest',
        enabled: this.preset.onboarding.interestMenu !== false,
        title: 'Interest roles',
        description: 'These roles are cosmetic and never ping. They help people find each other.',
      },
    ]

    for (const menu of menus) {
      if (!menu.enabled) continue
      const roles = this.preset.roles.filter((role) => role.selfServe?.menu === menu.kind)
      if (roles.length === 0) continue
      const options = roles.map((role) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(role.name)
          .setValue(role.key)
          .setDescription(truncate(role.selfServe?.description ?? role.description ?? role.name, 100))
          .setEmoji(role.selfServe?.emoji ?? '🔹'),
      )
      const select = new StringSelectMenuBuilder()
        .setCustomId(`gw:roles:${menu.kind}`)
        .setPlaceholder(`Choose your ${menu.kind} roles`)
        .setMinValues(0)
        .setMaxValues(roles.length)
        .addOptions(options)
      const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)
      const embed = new EmbedBuilder()
        .setTitle(`${this.preset.name} · ${menu.title}`)
        .setDescription(menu.description)
        .setColor(0x2f81f7)

      const previousId = this.store.managed('menu', menu.kind)
      if (previousId) {
        const previous = await channel.messages.fetch(previousId).catch(() => null)
        if (previous) await previous.delete().catch(() => null)
      }

      const message = await channel.send({ embeds: [embed], components: [row], allowedMentions: { parse: [] } })
      await message.pin().catch(() => warnings.push(`Could not pin the ${menu.kind} role menu.`))
      this.store.setManaged('menu', menu.kind, message.id)
      result[menu.kind] = message.id
    }
    return result
  }

  /**
   * Community Onboarding gives each member a personalised channel list. A
   * channel that is not a default or an answer is invisible in the sidebar even
   * when ViewChannel is allowed, so name the ones members will have to browse.
   */
  private reportOnboardingGaps(warnings: string[]): void {
    const gaps = onboardingGaps(this.preset)
    if (gaps.roleMenuHidden) {
      const key = this.preset.onboarding.roleMenuChannel
      const channel = this.preset.channels.find((spec) => spec.key === key)
      warnings.push(
        `#${channel?.name ?? key} is the role menu but is not in onboarding; new members will not see it. Add it to default channels.`,
      )
    }
    if (gaps.channels.length > 0) {
      warnings.push(
        `Not in onboarding, so new members will only find them via Browse Channels: ${gaps.channels.map((name) => `#${name}`).join(', ')}.`,
      )
    }
  }

  /**
   * Presets declare the commands they expect. Registration also depends on
   * copy, a reference dataset, or a sources bridge, so a missing input silently
   * removes a command. Warn instead of leaving the operator to notice.
   */
  private warnMissingCommandData(warnings: string[]): void {    const declared = new Set((this.preset.commands ?? []).map((command) => command.name))
    if (declared.has('faq') && !this.loaded.copy.has('faq')) {
      warnings.push('The preset lists /faq but has no copy.faq; the command will not be registered.')
    }
    if (declared.has('lookup') && !this.loaded.reference) {
      warnings.push('The preset lists /lookup but has no reference dataset; the command will not be registered.')
    }
    if (['digest', 'sync', 'queue', 'issue'].some((name) => declared.has(name)) && !this.config.sourcesUrl) {
      warnings.push('The preset lists sources commands but SOURCES_URL is unset; they will not be registered.')
    }
  }

  async setupGuild(guild: Guild): Promise<SetupResult> {
    if (guild.id !== this.config.guildId) throw new SetupError('The bot is connected to a different guild than DISCORD_GUILD_ID.')
    const me = guild.members.me ?? (await guild.members.fetchMe())
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      throw new SetupError('The bot needs Manage Roles to create roles. Re-invite it with Manage Roles.')
    }
    if (!me.permissions.has(PermissionFlagsBits.ManageChannels)) {
      throw new SetupError('The bot needs Manage Channels to create the server layout.')
    }
    this.canMentionEveryone = me.permissions.has(PermissionFlagsBits.MentionEveryone)

    if (this.preset.server?.description) {
      await guild.edit({ description: this.preset.server.description }).catch(() => null)
    }

    const created: string[] = []
    const reused: string[] = []
    const warnings: string[] = []
    const roles: Record<string, string> = {}
    this.warnMissingCommandData(warnings)
    if (!this.canMentionEveryone) {
      warnings.push(
        'The bot lacks Mention Everyone, so managed channels could not deny @everyone mentions. Grant Mention Everyone to the bot role (or re-invite with it) and rerun setup.',
      )
    }

    for (const spec of this.preset.roles) {
      this.log.debug(`Ensuring role ${spec.key} (${spec.name})`)
      roles[spec.key] = await this.ensureRole(guild, spec, created, reused, warnings)
    }
    this.log.debug('Arranging role positions')
    await this.arrangeRoles(guild, warnings)
    if (this.config.moderationEnabled) {
      await this.arrangeMemberPermissions(guild, warnings)
    }

    const categories: Record<string, string> = {}
    for (const spec of this.preset.categories) {
      this.log.debug(`Ensuring category ${spec.key} (${spec.name})`)
      categories[spec.key] = await this.ensureCategory(guild, spec, created, reused, warnings)
    }
    await this.arrangeCategories(guild, warnings)

    const channels: Record<string, string> = {}
    for (const spec of this.preset.channels) {
      this.log.debug(`Ensuring channel ${spec.key} (${spec.name})`)
      const categoryId = categories[spec.category]
      if (!categoryId) {
        warnings.push(`Skipped #${spec.name}: category "${spec.category}" was not created.`)
        continue
      }
      channels[spec.key] = await this.ensureChannel(guild, categoryId, spec, created, reused, warnings)
    }

    await this.arrangeChannels(guild, warnings)
    await this.setupOnboarding(guild, warnings)
    this.reportOnboardingGaps(warnings)
    await this.postStarterContent(guild, warnings)
    const autoModRules = await this.setupAutoModeration(guild, warnings)
    const roleMenuMessageIds = await this.postRoleMenus(guild, warnings)

    this.log.info(
      `Setup complete: ${created.length} created, ${reused.length} reused, ${warnings.length} warning(s)`,
    )
    return { created, reused, warnings, categories, channels, roles, autoModRules, roleMenuMessageIds }
  }
}

export { isText }
