import { EmbedBuilder, type Guild } from 'discord.js'
import { truncate } from '../util/text'
import { logAction, type ModerationContext } from './modlog'
import { UserError } from '../util/errors'

export async function warnMember(
  ctx: ModerationContext,
  guild: Guild,
  targetId: string,
  moderatorId: string,
  reason: string,
): Promise<{ id: number; count: number; total: number }> {
  const id = ctx.store.addWarning(targetId, moderatorId, reason)
  const expiry = ctx.config.warningExpiryDays
  const count = ctx.store.warningCount(targetId, expiry)
  const total = ctx.store.warningTotals(targetId)
  const member = await guild.members.fetch(targetId).catch(() => null)
  const expiryNote = expiry > 0 ? `Warnings expire after ${expiry} day(s) without another warning.` : ''
  await member
    ?.send({
      embeds: [
        new EmbedBuilder()
          .setTitle(`Warning in ${guild.name}`)
          .setDescription(truncate(reason, 1000))
          .addFields(
            { name: 'Active warnings', value: String(count), inline: true },
            { name: 'Lifetime warnings', value: String(total), inline: true },
          )
          .setColor(0xd29922)
          .setFooter({
            text: [expiryNote, 'If you think this is wrong, use /appeal in the server.'].filter(Boolean).join(' '),
          }),
      ],
    })
    .catch(() => null)
  await logAction(
    ctx,
    guild,
    new EmbedBuilder()
      .setTitle('Member warned')
      .setDescription(`<@${targetId}> received a warning.`)
      .addFields(
        { name: 'Reason', value: truncate(reason, 1000) },
        { name: 'Active', value: String(count), inline: true },
        { name: 'Lifetime', value: String(total), inline: true },
        { name: 'Moderator', value: `<@${moderatorId}>`, inline: true },
      )
      .setColor(0xd29922),
    {
      actorId: moderatorId,
      action: 'warning.create',
      targetId,
      detail: { warningId: id, reason: truncate(reason, 300), active: count, lifetime: total },
    },
  )
  return { id, count, total }
}

export function warningsEmbed(ctx: ModerationContext, targetId: string): EmbedBuilder {
  const warnings = ctx.store.warningsFor(targetId)
  const expiry = ctx.config.warningExpiryDays
  const cutoff = expiry > 0 ? new Date(Date.now() - expiry * 86_400_000).toISOString() : ''
  const active = expiry > 0 ? ctx.store.warningCount(targetId, expiry) : warnings.length
  const total = ctx.store.warningTotals(targetId)
  const lines = warnings.map((warning) => {
    const expired = Boolean(cutoff && warning.created_at < cutoff)
    return `• ${warning.created_at.slice(0, 10)} — ${truncate(warning.reason, 180)} (<@${warning.moderator_id}>)${expired ? ' *(expired)*' : ''}`
  })
  return new EmbedBuilder()
    .setTitle(`Warnings for <@${targetId}>`)
    .setDescription(lines.length > 0 ? lines.join('\n') : 'No warnings on record.')
    .addFields(
      { name: 'Active', value: String(active), inline: true },
      { name: 'Lifetime', value: String(total), inline: true },
      {
        name: 'Expiry',
        value: expiry > 0 ? `${expiry} day(s)` : 'Disabled',
        inline: true,
      },
    )
    .setColor(0x2f81f7)
}

export async function timeoutMember(
  ctx: ModerationContext,
  guild: Guild,
  targetId: string,
  moderatorId: string,
  durationMs: number,
  reason: string,
): Promise<void> {
  const member = await guild.members.fetch(targetId).catch(() => null)
  if (!member) throw new UserError('That member is not in the server.')
  if (!member.moderatable)
    throw new UserError('I cannot time out that member. Check the role hierarchy and permissions.')
  await member.timeout(durationMs, reason || 'Moderation action')
  await logAction(
    ctx,
    guild,
    new EmbedBuilder()
      .setTitle('Member timed out')
      .setDescription(`<@${targetId}> was timed out for ${Math.round(durationMs / 60_000)} minute(s).`)
      .addFields(
        { name: 'Reason', value: truncate(reason || 'No reason provided', 1000) },
        { name: 'Moderator', value: `<@${moderatorId}>`, inline: true },
      )
      .setColor(0xcf222e),
    {
      actorId: moderatorId,
      action: 'timeout.create',
      targetId,
      detail: { minutes: Math.round(durationMs / 60_000), reason: truncate(reason || '', 300) },
    },
  )
}
