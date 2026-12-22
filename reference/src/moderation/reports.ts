import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Guild } from 'discord.js'
import type { AppealRecord, ReportRecord } from '../store'
import { formatUtc } from '../util/time'
import { truncate } from '../util/text'
import { bestEffort } from '../util/best-effort'
import { isWritable, logAction, modlogChannel, recordAudit, type ModerationContext } from './modlog'
import { UserError } from '../util/errors'

function ageLabel(iso: string): string {
  const ms = Math.max(0, Date.now() - Date.parse(iso))
  if (ms < 3_600_000) return `${Math.max(1, Math.round(ms / 60_000))}m`
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h`
  return `${Math.round(ms / 86_400_000)}d`
}

export function reportEmbed(report: ReportRecord): EmbedBuilder {
  const status = report.status === 'open' ? 'Open' : report.status === 'claimed' ? 'Claimed' : 'Resolved'
  return new EmbedBuilder()
    .setTitle(`Member report #${report.id}`)
    .setDescription(truncate(report.reason, 2000))
    .addFields(
      { name: 'Reporter', value: `<@${report.reporter_id}>`, inline: true },
      { name: 'Reported member', value: `<@${report.target_id}>`, inline: true },
      { name: 'Status', value: status, inline: true },
      { name: 'Opened', value: `${ageLabel(report.created_at)} ago`, inline: true },
      ...(report.claimed_by ? [{ name: 'Claimed by', value: `<@${report.claimed_by}>`, inline: true }] : []),
      ...(report.claimed_at ? [{ name: 'Claimed', value: formatUtc(report.claimed_at), inline: true }] : []),
      ...(report.link ? [{ name: 'Message', value: truncate(report.link, 500) }] : []),
      ...(report.resolved_at ? [{ name: 'Resolved', value: formatUtc(report.resolved_at), inline: true }] : []),
      ...(report.resolved_by ? [{ name: 'Resolved by', value: `<@${report.resolved_by}>`, inline: true }] : []),
      ...(report.resolution ? [{ name: 'Resolution note', value: truncate(report.resolution, 1000) }] : []),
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

/** One staff-log summary when open/claimed reports are older than the threshold. */
export async function sweepStaleReports(ctx: ModerationContext, guild: Guild): Promise<number> {
  if (ctx.config.reportStaleHours <= 0) return 0
  const cutoff = Date.now() - ctx.config.reportStaleHours * 3_600_000
  const stale = ctx.store.listOpenReports().filter((report) => Date.parse(report.created_at) < cutoff)
  if (stale.length === 0) return 0
  const key = stale.map((report) => `${report.id}:${report.status}`).join(',')
  if (ctx.store.get('reports.stale.key') === key) return 0
  const lines = stale.map(
    (report) =>
      `• #${report.id} ${report.status} for ${ageLabel(report.created_at)} — <@${report.reporter_id}> → <@${report.target_id}>`,
  )
  await logAction(
    ctx,
    guild,
    new EmbedBuilder()
      .setTitle('Stale reports')
      .setDescription(truncate(lines.join('\n'), 4000))
      .setColor(0xd29922),
    { actorId: 'system', action: 'report.stale_sweep', detail: { count: stale.length } },
  )
  ctx.store.set('reports.stale.key', key)
  return stale.length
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
    embeds: [appealEmbed(appeal, ctx)],
    components: appealButtons(appeal),
    allowedMentions: { parse: [] },
  })
  ctx.store.setAppealMessage(appeal.id, channel.id, message.id)
  recordAudit(ctx, {
    actorId: appeal.member_id,
    action: 'appeal.create',
    targetId: appeal.member_id,
    detail: { appealId: appeal.id, action: appeal.action, actionRef: appeal.action_ref ? 'provided' : null },
    discordMessageId: message.id,
  })
}

export async function refreshAppeal(ctx: ModerationContext, guild: Guild, appeal: AppealRecord): Promise<void> {
  if (!appeal.channel_id || !appeal.message_id) return
  const channel = await guild.channels.fetch(appeal.channel_id).catch(() => null)
  if (!channel || !isWritable(channel)) return
  const message = await channel.messages.fetch(appeal.message_id).catch(() => null)
  if (!message) return
  await bestEffort(
    message.edit({ embeds: [appealEmbed(appeal, ctx)], components: appealButtons(appeal) }),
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
        .setLabel('Review')
        .setStyle(ButtonStyle.Success),
    ),
  ]
}

export function appealEmbed(appeal: AppealRecord, ctx?: ModerationContext): EmbedBuilder {
  const recusal = Boolean(
    ctx &&
      appeal.reviewer_id &&
      ctx.store.warningsFor(appeal.member_id, 50).some((warning) => warning.moderator_id === appeal.reviewer_id),
  )
  return new EmbedBuilder()
    .setTitle(`Appeal #${appeal.id}`)
    .setDescription(truncate(appeal.reason, 2000))
    .addFields(
      { name: 'Member', value: `<@${appeal.member_id}>`, inline: true },
      { name: 'Action', value: truncate(appeal.action, 500), inline: true },
      { name: 'Status', value: appeal.status, inline: true },
      ...(appeal.action_ref ? [{ name: 'Action reference', value: truncate(appeal.action_ref, 500) }] : []),
      ...(appeal.reviewer_id ? [{ name: 'Reviewer', value: `<@${appeal.reviewer_id}>`, inline: true }] : []),
      ...(appeal.resolved_at ? [{ name: 'Reviewed', value: formatUtc(appeal.resolved_at), inline: true }] : []),
      ...(appeal.outcome ? [{ name: 'Outcome', value: appeal.outcome, inline: true }] : []),
      ...(appeal.resolution_note ? [{ name: 'Resolution note', value: truncate(appeal.resolution_note, 1000) }] : []),
      ...(recusal
        ? [{ name: 'Recusal notice', value: 'The reviewer was the original moderator on this member’s warning.' }]
        : []),
    )
    .setColor(
      appeal.outcome === 'reversed'
        ? 0x2ea44f
        : appeal.outcome === 'reduced'
          ? 0xd29922
          : appeal.status === 'resolved'
            ? 0x8c97a2
            : 0xd29922,
    )
    .setTimestamp(new Date(appeal.created_at))
}
