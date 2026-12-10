import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageType,
  PermissionFlagsBits,
  type AutoModerationActionExecution,
  type Guild,
  type GuildMember,
  type Message,
  type NewsChannel,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { AppealRecord, ReportRecord, Store } from './store'
import type { Access } from './types'
import { truncate } from './util/text'
import { formatUtc, isoSinceMinutes } from './util/time'

export type LockdownScope = 'community' | 'support' | 'all'

export function isBotPinMessage(message: { type: MessageType; author: { id: string } }, botId?: string): boolean {
  return message.type === MessageType.ChannelPinnedMessage && Boolean(botId) && message.author.id === botId
}

export function lockdownChannelKeys(loaded: LoadedPreset, scope: LockdownScope): string[] {
  const channels = [...loaded.channels.values()].filter((channel) => channel.access === 'open')
  if (scope === 'all') return channels.map((channel) => channel.key)

  const category = scope === 'community' ? 'community' : 'support'
  const selected = channels.filter((channel) => channel.category === category)
  if (selected.length > 0) return selected.map((channel) => channel.key)

  // A preset may not use the default category keys. Fall back to all open
  // channels rather than silently doing nothing during a raid.
  return channels.map((channel) => channel.key)
}

function isWritable(channel: unknown): channel is TextChannel | NewsChannel | ThreadChannel {
  const type = (channel as { type?: ChannelType } | null)?.type
  return type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement || type === ChannelType.PublicThread
}

function accessLabel(access: Access): string {
  return access.replace('-', ' ')
}

export class ModerationService {
  constructor(
    private readonly config: Config,
    private readonly loaded: LoadedPreset,
    private readonly store: Store,
    private readonly log: Logger,
  ) {}

  private async channelByKey(guild: Guild, key: string) {
    const id = this.store.managed('channel', key)
    if (!id) return null
    return (guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null))) ?? null
  }

  private async modlog(guild: Guild) {
    const key = this.loaded.preset.automod.modlogChannel
    if (!key) return null
    const channel = await this.channelByKey(guild, key)
    return isWritable(channel) ? channel : null
  }

  private async logAction(guild: Guild, embed: EmbedBuilder): Promise<void> {
    const channel = await this.modlog(guild)
    if (channel) await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => null)
  }

  /**
   * A short public welcome for a new member. Only enabled when the preset sets
   * `onboarding.welcomeMessage`, because it needs the privileged Server Members
   * intent and some teams prefer to keep joins quiet.
   */
  async postPublicWelcome(member: GuildMember): Promise<void> {
    const channel = await this.channelByKey(member.guild, this.loaded.preset.onboarding.welcomeChannel)
    if (!isWritable(channel)) return
    const rules = this.store.managed('channel', this.loaded.preset.onboarding.rulesChannel)
    const help = this.store.managed('channel', 'help')
    const roles = this.store.managed('channel', this.loaded.preset.onboarding.roleMenuChannel)
    const lines = [
      `Welcome, <@${member.id}>.`,
      rules ? `Start with the rules in <#${rules}>.` : 'Start with the rules.',
      roles ? `Pick your roles in <#${roles}>.` : '',
      help ? `Ask anything in <#${help}>.` : '',
    ].filter(Boolean)
    await channel
      .send({
        content: lines.join(' '),
        allowedMentions: { users: [member.id] },
      })
      .catch(() => null)
  }

  async warn(guild: Guild, targetId: string, moderatorId: string, reason: string): Promise<{ id: number; count: number }> {
    const id = this.store.addWarning(targetId, moderatorId, reason)
    const count = this.store.warningCount(targetId)
    const member = await guild.members.fetch(targetId).catch(() => null)
    await member
      ?.send({
        embeds: [
          new EmbedBuilder()
            .setTitle(`Warning in ${guild.name}`)
            .setDescription(truncate(reason, 1000))
            .addFields({ name: 'Warning count', value: String(count), inline: true })
            .setColor(0xd29922)
            .setFooter({ text: 'If you think this is wrong, use /appeal in the server.' }),
        ],
      })
      .catch(() => null)
    await this.logAction(
      guild,
      new EmbedBuilder()
        .setTitle('Member warned')
        .setDescription(`<@${targetId}> received a warning.`)
        .addFields(
          { name: 'Reason', value: truncate(reason, 1000) },
          { name: 'Count', value: String(count), inline: true },
          { name: 'Moderator', value: `<@${moderatorId}>`, inline: true },
        )
        .setColor(0xd29922),
    )
    return { id, count }
  }

  warningsEmbed(targetId: string) {
    const warnings = this.store.warningsFor(targetId)
    const lines = warnings.map(
      (warning) => `• ${warning.created_at.slice(0, 10)} — ${truncate(warning.reason, 180)} (<@${warning.moderator_id}>)`,
    )
    return new EmbedBuilder()
      .setTitle(`Warnings for <@${targetId}>`)
      .setDescription(lines.length > 0 ? lines.join('\n') : 'No warnings on record.')
      .setColor(0x2f81f7)
  }

  async timeout(
    guild: Guild,
    targetId: string,
    moderatorId: string,
    durationMs: number,
    reason: string,
  ): Promise<void> {
    const member = await guild.members.fetch(targetId).catch(() => null)
    if (!member) throw new Error('That member is not in the server.')
    if (!member.moderatable) throw new Error('I cannot time out that member. Check the role hierarchy and permissions.')
    await member.timeout(durationMs, reason || 'Moderation action')
    await this.logAction(
      guild,
      new EmbedBuilder()
        .setTitle('Member timed out')
        .setDescription(`<@${targetId}> was timed out for ${Math.round(durationMs / 60_000)} minute(s).`)
        .addFields(
          { name: 'Reason', value: truncate(reason || 'No reason provided', 1000) },
          { name: 'Moderator', value: `<@${moderatorId}>`, inline: true },
        )
        .setColor(0xcf222e),
    )
  }

  async purge(channel: TextChannel | NewsChannel | ThreadChannel, count: number, targetId?: string): Promise<number> {
    const messages = await channel.messages.fetch({ limit: count })
    const deletable = messages.filter((message) => !message.pinned && (!targetId || message.author.id === targetId))
    if (deletable.size === 0) return 0
    if (deletable.size === 1) {
      await deletable.first()!.delete()
      return 1
    }
    const deleted = await channel.bulkDelete(deletable, true)
    return deleted.size
  }

  async slowmode(channel: TextChannel | NewsChannel | ThreadChannel, seconds: number): Promise<void> {
    if (typeof channel.setRateLimitPerUser !== 'function') throw new Error('Slowmode is not available in this channel.')
    await channel.setRateLimitPerUser(seconds, 'Moderation action')
  }

  async lockdown(guild: Guild, scope: LockdownScope, reason: string): Promise<string[]> {
    const changed: string[] = []
    for (const key of lockdownChannelKeys(this.loaded, scope)) {
      const channel = await this.channelByKey(guild, key)
      if (!channel || !('permissionOverwrites' in channel)) continue
      const voice = channel.type === ChannelType.GuildVoice
      await channel.permissionOverwrites
        .edit(
          guild.roles.everyone,
          voice
            ? { Connect: false, Speak: false, Stream: false }
            : {
                SendMessages: false,
                SendMessagesInThreads: false,
                CreatePublicThreads: false,
              },
          { reason: `Lockdown: ${reason}` },
        )
        .catch(() => null)
      changed.push(channel.name)
    }
    this.store.set('moderation.lockdown', JSON.stringify({ scope, reason, changed, at: new Date().toISOString() }))
    this.log.warn(`Lockdown (${scope}): ${changed.join(', ')}`)
    await this.logAction(
      guild,
      new EmbedBuilder()
        .setTitle('Lockdown enabled')
        .setDescription(changed.length > 0 ? changed.map((name) => `#${name}`).join(', ') : 'No channels matched.')
        .addFields({ name: 'Scope', value: scope, inline: true }, { name: 'Reason', value: reason || 'Not given' })
        .setColor(0xcf222e),
    )
    return changed
  }

  async unlock(guild: Guild, scope: LockdownScope): Promise<string[]> {
    const changed: string[] = []
    for (const key of lockdownChannelKeys(this.loaded, scope)) {
      const channel = await this.channelByKey(guild, key)
      if (!channel || !('permissionOverwrites' in channel)) continue
      const voice = channel.type === ChannelType.GuildVoice
      await channel.permissionOverwrites
        .edit(
          guild.roles.everyone,
          voice
            ? { Connect: true, Speak: true, Stream: true }
            : {
                SendMessages: true,
                SendMessagesInThreads: true,
                CreatePublicThreads: true,
              },
          { reason: 'Lockdown lifted' },
        )
        .catch(() => null)
      changed.push(channel.name)
    }
    this.store.delete('moderation.lockdown')
    this.log.info(`Unlocked (${scope}): ${changed.join(', ')}`)
    await this.logAction(
      guild,
      new EmbedBuilder()
        .setTitle('Lockdown lifted')
        .setDescription(changed.length > 0 ? changed.map((name) => `#${name}`).join(', ') : 'No channels matched.')
        .addFields({ name: 'Scope', value: scope, inline: true })
        .setColor(0x2ea44f),
    )
    return changed
  }

  async onSystemMessage(message: Message): Promise<boolean> {
    if (!isBotPinMessage(message, message.client.user?.id)) return false
    await message.delete().catch(() => null)
    return true
  }

  async cleanupPinMessages(guild: Guild): Promise<number> {
    let deleted = 0
    await guild.channels.fetch().catch(() => null)
    for (const channel of guild.channels.cache.values()) {
      if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) continue
      const messages = await channel.messages.fetch({ limit: 50 }).catch(() => null)
      if (!messages) continue
      for (const message of messages.values()) {
        if (!isBotPinMessage(message, guild.client.user?.id)) continue
        await message.delete().catch(() => null)
        deleted += 1
      }
    }
    return deleted
  }

  async onHoneypot(guild: Guild, message: Message): Promise<boolean> {
    const key = this.loaded.preset.automod.honeypotChannel
    if (!key) return false
    const channelId = this.store.managed('channel', key)
    if (!channelId || message.channelId !== channelId) return false
    if (message.author.bot) return false
    const member = message.member
    if (!member) return false
    if (
      member.permissions.has(PermissionFlagsBits.Administrator) ||
      member.permissions.has(PermissionFlagsBits.ManageGuild) ||
      member.permissions.has(PermissionFlagsBits.ManageMessages)
    ) {
      return false
    }

    await message.delete().catch(() => null)
    const until = Math.min(this.config.honeypotTimeoutMinutes, 28 * 24 * 60) * 60_000
    const canTimeout = member.moderatable
    if (canTimeout) await member.timeout(until, 'Posted in the honeypot channel').catch(() => null)
    await this.logAction(
      guild,
      new EmbedBuilder()
        .setTitle('Honeypot triggered')
        .setDescription(`<@${message.author.id}> posted in <#${channelId}>.`)
        .addFields(
          { name: 'Action', value: canTimeout ? `${this.config.honeypotTimeoutMinutes} minute timeout` : 'Message deleted' },
          { name: 'Channel', value: `<#${channelId}>`, inline: true },
          { name: 'Account created', value: message.author.createdAt.toISOString().slice(0, 10), inline: true },
          { name: 'Joined', value: member.joinedAt?.toISOString().slice(0, 10) ?? 'unknown', inline: true },
        )
        .setColor(0xcf222e),
    )
    return true
  }

  async onJoin(member: GuildMember): Promise<void> {
    if (this.loaded.preset.onboarding.welcomeDm) {
      const welcome = this.loaded.copy.get('welcome')
      if (welcome) {
        await member
          .send({ content: truncate(welcome, 1900), allowedMentions: { parse: [] } })
          .catch(() => null)
      }
    }
    if (this.loaded.preset.onboarding.welcomeMessage) {
      await this.postPublicWelcome(member).catch((error: unknown) => {
        this.log.warn(`Could not post the public welcome: ${String(error)}`)
      })
    }
    if (!this.config.joinAlertsEnabled) return
    this.store.addJoin(member.id)
    const since = isoSinceMinutes(this.config.joinBurstWindowSeconds / 60)
    const count = this.store.joinsSince(since)
    if (count < this.config.joinBurstThreshold) return
    const last = this.store.get('joinburst.lastAlertAt')
    if (last && Date.now() - Date.parse(last) < this.config.joinBurstWindowSeconds * 1000) return
    this.store.set('joinburst.lastAlertAt', new Date().toISOString())
    await this.logAction(
      member.guild,
      new EmbedBuilder()
        .setTitle('Join burst detected')
        .setDescription(
          `${count} members joined in the last ${this.config.joinBurstWindowSeconds} seconds. Review the member list before acting.`,
        )
        .addFields({ name: 'Latest member', value: `<@${member.id}>`, inline: true })
        .setColor(0xd29922),
    )
  }

  async onAutoMod(execution: AutoModerationActionExecution): Promise<void> {
    const guild = execution.guild
    const rule = execution.autoModerationRule?.name ?? 'AutoMod'
    const action = execution.action.type
    await this.logAction(
      guild,
      new EmbedBuilder()
        .setTitle('AutoMod action')
        .setDescription(`Rule **${rule}** triggered in <#${execution.channelId ?? ''}>.`)
        .addFields(
          { name: 'Member', value: `<@${execution.userId}>`, inline: true },
          { name: 'Action type', value: String(action), inline: true },
          ...(execution.matchedKeyword ? [{ name: 'Matched keyword', value: truncate(execution.matchedKeyword, 200) }] : []),
        )
        .setColor(0xd29922),
    )
  }

  reportEmbed(report: ReportRecord): EmbedBuilder {
    const status = report.status === 'open' ? 'Open' : report.status === 'claimed' ? 'Claimed' : 'Resolved'
    return new EmbedBuilder()
      .setTitle(`Member report #${report.id}`)
      .setDescription(truncate(report.reason, 2000))
      .addFields(
        { name: 'Reporter', value: `<@${report.reporter_id}>`, inline: true },
        { name: 'Reported member', value: `<@${report.target_id}>`, inline: true },
        { name: 'Status', value: status, inline: true },
        ...(report.claimed_by ? [{ name: 'Claimed by', value: `<@${report.claimed_by}>`, inline: true }] : []),
        ...(report.link ? [{ name: 'Message', value: truncate(report.link, 500) }] : []),
        ...(report.resolved_at ? [{ name: 'Resolved', value: formatUtc(report.resolved_at), inline: true }] : []),
      )
      .setColor(report.status === 'resolved' ? 0x2ea44f : report.status === 'claimed' ? 0xd29922 : 0xcf222e)
      .setTimestamp(new Date(report.created_at))
  }

  reportButtons(report: ReportRecord): ActionRowBuilder<ButtonBuilder>[] {
    const row = new ActionRowBuilder<ButtonBuilder>()
    if (report.status === 'open') {
      row.addComponents(
        new ButtonBuilder().setCustomId(`gw:report:claim:${report.id}`).setLabel('Claim').setStyle(ButtonStyle.Primary),
      )
    }
    if (report.status !== 'resolved') {
      row.addComponents(
        new ButtonBuilder().setCustomId(`gw:report:resolve:${report.id}`).setLabel('Resolve').setStyle(ButtonStyle.Success),
      )
    }
    return row.components.length > 0 ? [row] : []
  }

  async postReport(guild: Guild, report: ReportRecord): Promise<void> {
    const channel = await this.modlog(guild)
    if (!channel) throw new Error('No mod-log channel is configured. Run setup first.')
    const message = await channel.send({
      embeds: [this.reportEmbed(report)],
      components: this.reportButtons(report),
      allowedMentions: { parse: [] },
    })
    this.store.setReportMessage(report.id, channel.id, message.id)
  }

  async refreshReport(guild: Guild, report: ReportRecord): Promise<void> {
    if (!report.channel_id || !report.message_id) return
    const channel = await guild.channels.fetch(report.channel_id).catch(() => null)
    if (!channel || !isWritable(channel)) return
    const message = await channel.messages.fetch(report.message_id).catch(() => null)
    if (!message) return
    await message
      .edit({ embeds: [this.reportEmbed(report)], components: this.reportButtons(report) })
      .catch(() => null)
  }

  async postAppeal(guild: Guild, appeal: AppealRecord): Promise<void> {
    const channel = await this.modlog(guild)
    if (!channel) throw new Error('No mod-log channel is configured. Run setup first.')
    const message = await channel.send({
      embeds: [this.appealEmbed(appeal)],
      components: this.appealButtons(appeal),
      allowedMentions: { parse: [] },
    })
    this.store.setAppealMessage(appeal.id, channel.id, message.id)
  }

  async refreshAppeal(guild: Guild, appeal: AppealRecord): Promise<void> {
    if (!appeal.channel_id || !appeal.message_id) return
    const channel = await guild.channels.fetch(appeal.channel_id).catch(() => null)
    if (!channel || !isWritable(channel)) return
    const message = await channel.messages.fetch(appeal.message_id).catch(() => null)
    if (!message) return
    await message
      .edit({ embeds: [this.appealEmbed(appeal)], components: this.appealButtons(appeal) })
      .catch(() => null)
  }

  appealButtons(appeal: AppealRecord): ActionRowBuilder<ButtonBuilder>[] {
    if (appeal.status === 'resolved') return []
    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`gw:appeal:resolve:${appeal.id}`)
          .setLabel('Mark reviewed')
          .setStyle(ButtonStyle.Success),
      ),
    ]
  }

  appealEmbed(appeal: AppealRecord): EmbedBuilder {
    return new EmbedBuilder()
      .setTitle(`Appeal #${appeal.id}`)
      .setDescription(truncate(appeal.reason, 2000))
      .addFields(
        { name: 'Member', value: `<@${appeal.member_id}>`, inline: true },
        { name: 'Action', value: truncate(appeal.action, 500), inline: true },
        { name: 'Status', value: appeal.status, inline: true },
        ...(appeal.reviewer_id ? [{ name: 'Reviewer', value: `<@${appeal.reviewer_id}>`, inline: true }] : []),
        ...(appeal.resolved_at ? [{ name: 'Reviewed', value: formatUtc(appeal.resolved_at), inline: true }] : []),
      )
      .setColor(appeal.status === 'resolved' ? 0x2ea44f : 0xd29922)
      .setTimestamp(new Date(appeal.created_at))
  }

  describeScope(scope: LockdownScope): string {
    const keys = lockdownChannelKeys(this.loaded, scope)
    return `${scope} (${keys.length} channel${keys.length === 1 ? '' : 's'})`
  }

  describeAccess(access: Access): string {
    return accessLabel(access)
  }
}
