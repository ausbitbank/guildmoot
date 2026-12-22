import { PermissionFlagsBits, type ChatInputCommandInteraction } from 'discord.js'
import { parseDuration } from '../util/text'
import {
  APPEAL_COOLDOWN_MS,
  hasPermission,
  isWritable,
  markCooldown,
  REPORT_COOLDOWN_MS,
  requireGuild,
  respond,
  withinCooldown,
  type AppContext,
  type WritableChannel,
} from './shared'
import { UserError } from '../util/errors'

export async function handleWarn(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const target = interaction.options.getUser('member', true)
  const reason = interaction.options.getString('reason', true)
  const result = await ctx.moderation.warn(guild, target.id, interaction.user.id, reason)
  await respond(interaction, `Warning #${result.id} logged. ${target.username} now has ${result.count}.`)
}

export async function handleWarnings(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const target = interaction.options.getUser('member') ?? interaction.user
  const self = target.id === interaction.user.id
  const isStaff =
    hasPermission(interaction, PermissionFlagsBits.ModerateMembers) ||
    hasPermission(interaction, PermissionFlagsBits.ManageGuild)
  if (!self && !isStaff) throw new UserError('You can only view your own warnings.')
  await respond(interaction, '', [ctx.moderation.warningsEmbed(target.id)])
}

export async function handleTimeout(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const target = interaction.options.getUser('member', true)
  const duration = interaction.options.getString('duration', true)
  const reason = interaction.options.getString('reason') ?? 'No reason provided'
  await ctx.moderation.timeout(guild, target.id, interaction.user.id, parseDuration(duration), reason)
  await respond(interaction, `Timed out ${target.username} for ${duration}.`)
}

export async function handlePurge(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const channel = interaction.channel
  if (!isWritable(channel)) throw new UserError('This channel does not support purging.')
  const count = interaction.options.getInteger('count', true)
  const target = interaction.options.getUser('member')
  const deleted = await ctx.moderation.purge(channel as WritableChannel, count, target?.id, interaction.user.id)
  await respond(interaction, `Deleted ${deleted} message(s).`)
}

export async function handleSlowmode(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const channel = interaction.channel
  if (!isWritable(channel)) throw new UserError('This channel does not support slowmode.')
  const seconds = interaction.options.getInteger('seconds', true)
  await ctx.moderation.slowmode(channel as WritableChannel, seconds, interaction.user.id)
  await respond(interaction, seconds === 0 ? 'Slowmode disabled.' : `Slowmode set to ${seconds}s.`)
}

export async function handleLockdownOrUnlock(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const name = interaction.commandName
  const scope = (interaction.options.getString('scope') ?? 'community') as 'community' | 'support' | 'all'
  const reason = interaction.options.getString('reason') ?? 'Not given'
  const changed =
    name === 'lockdown'
      ? await ctx.moderation.lockdown(guild, scope, reason, interaction.user.id)
      : await ctx.moderation.unlock(guild, scope, interaction.user.id)
  await respond(
    interaction,
    changed.length > 0
      ? `${name === 'lockdown' ? 'Locked' : 'Unlocked'}: ${changed.map((value) => `#${value}`).join(', ')}`
      : 'No channels matched that scope.',
  )
}

export async function handleReport(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const target = interaction.options.getUser('member', true)
  if (target.id === interaction.user.id) throw new UserError('You cannot report yourself.')
  const key = `report.last:${interaction.user.id}`
  if (withinCooldown(ctx, key, REPORT_COOLDOWN_MS)) {
    throw new UserError('You just sent a report. Wait a moment before sending another.')
  }
  const reason = interaction.options.getString('reason', true)
  const link = interaction.options.getString('link') ?? undefined
  const report = ctx.store.createReport({ reporterId: interaction.user.id, targetId: target.id, reason, link })
  markCooldown(ctx, key)
  await ctx.moderation.postReport(guild, report)
  await respond(interaction, `Report #${report.id} sent to the moderators.`)
}

export async function handleAppeal(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const key = `appeal.last:${interaction.user.id}`
  if (withinCooldown(ctx, key, APPEAL_COOLDOWN_MS)) {
    throw new UserError('You just sent an appeal. Wait a few minutes before sending another.')
  }
  const reason = interaction.options.getString('reason', true)
  const actionRef = interaction.options.getString('reference') ?? undefined
  const appeal = ctx.store.createAppeal({
    memberId: interaction.user.id,
    action: actionRef ? `Moderation action (${actionRef})` : 'Moderation action',
    reason,
    actionRef,
  })
  markCooldown(ctx, key)
  await ctx.moderation.postAppeal(guild, appeal)
  await respond(interaction, `Appeal #${appeal.id} sent to the moderators.`)
}
