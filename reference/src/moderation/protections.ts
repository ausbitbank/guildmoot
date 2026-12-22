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
} from 'discord.js'
import { isoSinceMinutes } from '../util/time'
import { truncate } from '../util/text'
import { attributeJoin } from './invites'
import { channelByKey, isWritable, logAction, type ModerationContext } from './modlog'

export function isBotPinMessage(message: { type: MessageType; author: { id: string } }, botId?: string): boolean {
  return message.type === MessageType.ChannelPinnedMessage && Boolean(botId) && message.author.id === botId
}

export async function onSystemMessage(message: Message): Promise<boolean> {
  if (!isBotPinMessage(message, message.client.user?.id)) return false
  await message.delete().catch(() => null)
  return true
}

export async function cleanupPinMessages(guild: Guild): Promise<number> {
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

export async function onHoneypot(ctx: ModerationContext, guild: Guild, message: Message): Promise<boolean> {
  const key = ctx.loaded.preset.automod.honeypotChannel
  if (!key) return false
  const channelId = ctx.store.managed('channel', key)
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
  const until = Math.min(ctx.config.honeypotTimeoutMinutes, 28 * 24 * 60) * 60_000
  const canTimeout = member.moderatable
  if (canTimeout) await member.timeout(until, 'Posted in the honeypot channel').catch(() => null)
  await logAction(
    ctx,
    guild,
    new EmbedBuilder()
      .setTitle('Honeypot triggered')
      .setDescription(`<@${message.author.id}> posted in <#${channelId}>.`)
      .addFields(
        {
          name: 'Action',
          value: canTimeout ? `${ctx.config.honeypotTimeoutMinutes} minute timeout` : 'Message deleted',
        },
        { name: 'Channel', value: `<#${channelId}>`, inline: true },
        { name: 'Account created', value: message.author.createdAt.toISOString().slice(0, 10), inline: true },
        { name: 'Joined', value: member.joinedAt?.toISOString().slice(0, 10) ?? 'unknown', inline: true },
      )
      .setColor(0xcf222e),
  )
  return true
}

export async function postPublicWelcome(ctx: ModerationContext, member: GuildMember): Promise<void> {
  const channel = await channelByKey(ctx, member.guild, ctx.loaded.preset.onboarding.welcomeChannel)
  if (!isWritable(channel)) return
  const rules = ctx.store.managed('channel', ctx.loaded.preset.onboarding.rulesChannel)
  const help = ctx.store.managed('channel', 'help')
  const roles = ctx.store.managed('channel', ctx.loaded.preset.onboarding.roleMenuChannel)
  const lines = [
    `Welcome, <@${member.id}>.`,
    rules ? `Start with the rules in <#${rules}>.` : 'Start with the rules.',
    roles ? `Pick your roles in <#${roles}>.` : '',
    help ? `Ask anything in <#${help}>.` : '',
  ].filter(Boolean)
  await channel.send({ content: lines.join(' '), allowedMentions: { users: [member.id] } }).catch(() => null)
}

export async function onJoin(ctx: ModerationContext, member: GuildMember): Promise<void> {
  if (ctx.loaded.preset.onboarding.welcomeDm) {
    const welcome = ctx.loaded.copy.get('welcome')
    if (welcome) {
      await member.send({ content: truncate(welcome, 1900), allowedMentions: { parse: [] } }).catch(() => null)
    }
  }
  if (ctx.loaded.preset.onboarding.welcomeMessage) {
    await postPublicWelcome(ctx, member).catch((error: unknown) => {
      ctx.log.warn(`Could not post the public welcome: ${String(error)}`)
    })
  }
  const attribution = await attributeJoin(member.guild).catch(() => undefined)
  ctx.store.addJoin(member.id, undefined, attribution)
  if (!ctx.config.joinAlertsEnabled) return
  const since = isoSinceMinutes(ctx.config.joinBurstWindowSeconds / 60)
  const count = ctx.store.joinsSince(since)
  if (count < ctx.config.joinBurstThreshold) return
  const last = ctx.store.get('joinburst.lastAlertAt')
  if (last && Date.now() - Date.parse(last) < ctx.config.joinBurstWindowSeconds * 1000) return
  ctx.store.set('joinburst.lastAlertAt', new Date().toISOString())
  await logAction(
    ctx,
    member.guild,
    new EmbedBuilder()
      .setTitle('Join burst detected')
      .setDescription(
        `${count} members joined in the last ${ctx.config.joinBurstWindowSeconds} seconds. Review the member list before acting.`,
      )
      .addFields({ name: 'Latest member', value: `<@${member.id}>`, inline: true })
      .setColor(0xd29922),
  )
}

export async function onAutoMod(ctx: ModerationContext, execution: AutoModerationActionExecution): Promise<void> {
  const guild = execution.guild
  const rule = execution.autoModerationRule?.name ?? 'AutoMod'
  const action = execution.action.type
  const eventId = ctx.store.recordAutomodEvent({
    ruleName: rule,
    actionType: String(action),
    channelId: execution.channelId ?? null,
    memberId: execution.userId ?? null,
    matchedKeyword: execution.matchedKeyword ?? null,
  })
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`gw:automod:false-positive:${eventId}`)
      .setLabel('False positive')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`gw:automod:good-catch:${eventId}`)
      .setLabel('Good catch')
      .setStyle(ButtonStyle.Success),
  )
  const messageId = await logAction(
    ctx,
    guild,
    new EmbedBuilder()
      .setTitle('AutoMod action')
      .setDescription(`Rule **${rule}** triggered in <#${execution.channelId ?? ''}>.`)
      .addFields(
        { name: 'Member', value: `<@${execution.userId}>`, inline: true },
        { name: 'Action type', value: String(action), inline: true },
        ...(execution.matchedKeyword
          ? [{ name: 'Matched keyword', value: truncate(execution.matchedKeyword, 200) }]
          : []),
      )
      .setColor(0xd29922),
    {
      actorId: 'system',
      action: 'automod.action',
      targetId: execution.userId ?? null,
      detail: { eventId, rule, actionType: String(action) },
      components: [row],
    },
  )
  if (messageId) ctx.store.setAutomodMessage(eventId, messageId)
}
