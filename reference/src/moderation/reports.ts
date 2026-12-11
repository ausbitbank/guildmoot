import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Guild } from 'discord.js'
import type { AppealRecord, ReportRecord } from '../store'
import { formatUtc } from '../util/time'
import { truncate } from '../util/text'
import { bestEffort } from '../util/best-effort'
import { isWritable, modlogChannel, type ModerationContext } from './modlog'
import { UserError } from '../util/errors'

export function reportEmbed(report: ReportRecord): EmbedBuilder {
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

export function reportButtons(report: ReportRecord): ActionRowBuilder<ButtonBuilder>[] {
  const row = new ActionRowBuilder<ButtonBuilder>()
  if (report.status === 'open') {
    row.addComponents(
      new ButtonBuilder().setCustomId(`gw:report:claim:${report.id}`).setLabel('Claim').setStyle(ButtonStyle.Primary),
    )
  }
  if (report.status !== 'resolved') {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`gw:report:resolve:${report.id}`)
        .setLabel('Resolve')
        .setStyle(ButtonStyle.Success),
    )
  }
  return row.components.length > 0 ? [row] : []
}

export async function postReport(ctx: ModerationContext, guild: Guild, report: ReportRecord): Promise<void> {
  const channel = await modlogChannel(ctx, guild)
  if (!channel) throw new UserError('No mod-log channel is configured. Run setup first.')
  const message = await channel.send({
    embeds: [reportEmbed(report)],
    components: reportButtons(report),
    allowedMentions: { parse: [] },
  })
  ctx.store.setReportMessage(report.id, channel.id, message.id)
}

export async function refreshReport(ctx: ModerationContext, guild: Guild, report: ReportRecord): Promise<void> {
  if (!report.channel_id || !report.message_id) return
  const channel = await guild.channels.fetch(report.channel_id).catch(() => null)
  if (!channel || !isWritable(channel)) return
  const message = await channel.messages.fetch(report.message_id).catch(() => null)
  if (!message) return
  await bestEffort(
    message.edit({ embeds: [reportEmbed(report)], components: reportButtons(report) }),
    ctx.log,
    `refresh report #${report.id}`,
  )
}

export async function postAppeal(ctx: ModerationContext, guild: Guild, appeal: AppealRecord): Promise<void> {
  const channel = await modlogChannel(ctx, guild)
  if (!channel) throw new UserError('No mod-log channel is configured. Run setup first.')
  const message = await channel.send({
    embeds: [appealEmbed(appeal)],
    components: appealButtons(appeal),
    allowedMentions: { parse: [] },
  })
  ctx.store.setAppealMessage(appeal.id, channel.id, message.id)
}

export async function refreshAppeal(ctx: ModerationContext, guild: Guild, appeal: AppealRecord): Promise<void> {
  if (!appeal.channel_id || !appeal.message_id) return
  const channel = await guild.channels.fetch(appeal.channel_id).catch(() => null)
  if (!channel || !isWritable(channel)) return
  const message = await channel.messages.fetch(appeal.message_id).catch(() => null)
  if (!message) return
  await bestEffort(
    message.edit({ embeds: [appealEmbed(appeal)], components: appealButtons(appeal) }),
    ctx.log,
    `refresh appeal #${appeal.id}`,
  )
}

export function appealButtons(appeal: AppealRecord): ActionRowBuilder<ButtonBuilder>[] {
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

export function appealEmbed(appeal: AppealRecord): EmbedBuilder {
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
