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
): Promise<{ id: number; count: number }> {
  const id = ctx.store.addWarning(targetId, moderatorId, reason)
  const count = ctx.store.warningCount(targetId)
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
  await logAction(
    ctx,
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

export function warningsEmbed(ctx: ModerationContext, targetId: string): EmbedBuilder {
  const warnings = ctx.store.warningsFor(targetId)
  const lines = warnings.map(
    (warning) => `• ${warning.created_at.slice(0, 10)} — ${truncate(warning.reason, 180)} (<@${warning.moderator_id}>)`,
  )
  return new EmbedBuilder()
    .setTitle(`Warnings for <@${targetId}>`)
    .setDescription(lines.length > 0 ? lines.join('\n') : 'No warnings on record.')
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
  )
}
