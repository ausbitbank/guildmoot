import {
  MessageFlags,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js'
import { parseFaq } from '../faq'
import type { MenuKind } from '../types'
import {
  canApproveSuggestion,
  canModerate,
  faqEmbed,
  markCooldown,
  requireGuild,
  respond,
  SUGGEST_COOLDOWN_MS,
  withinCooldown,
  type AppContext,
} from './shared'
import { UserError } from '../util/errors'

export async function handleFaqSelect(interaction: StringSelectMenuInteraction, ctx: AppContext): Promise<void> {
  const copy = ctx.loaded.copy.get('faq')
  if (!copy) throw new UserError('This server has no FAQ configured.')
  const entry = parseFaq(copy).find((item) => item.id === interaction.values[0])
  if (!entry) throw new UserError('That question is no longer available.')
  await respond(interaction, '', [faqEmbed(entry)])
}

export async function handleRoleMenu(interaction: StringSelectMenuInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const kind = interaction.customId.split(':')[2] as MenuKind
  const member = await guild.members.fetch(interaction.user.id).catch(() => null)
  if (!member) throw new UserError('Could not resolve your member record.')
  const me = guild.members.me ?? (await guild.members.fetchMe())
  const selected = new Set(interaction.values)
  const added: string[] = []
  const removed: string[] = []

  for (const spec of ctx.loaded.preset.roles) {
    if (spec.selfServe?.menu !== kind) continue
    const roleId = ctx.store.managed('role', spec.key)
    if (!roleId) continue
    const role = await guild.roles.fetch(roleId).catch(() => null)
    if (!role) continue
    if (me.roles.highest.position <= role.position) {
      throw new UserError(`I cannot manage **${role.name}** because my role is not above it. Move the bot role higher.`)
    }
    const has = member.roles.cache.has(roleId)
    if (selected.has(spec.key) && !has) {
      await member.roles.add(roleId, 'Self-serve role menu')
      added.push(role.name)
    } else if (!selected.has(spec.key) && has) {
      await member.roles.remove(roleId, 'Self-serve role menu')
      removed.push(role.name)
    }
  }

  const parts = [
    added.length ? `Added: ${added.join(', ')}` : '',
    removed.length ? `Removed: ${removed.join(', ')}` : '',
  ].filter(Boolean)
  await respond(interaction, parts.length > 0 ? parts.join('\n') : 'No role changes.')
}

export async function handleReportButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  if (!canModerate(interaction)) throw new UserError('You need Moderate Members to manage reports.')
  const [, , action, idRaw] = interaction.customId.split(':')
  const id = Number.parseInt(idRaw ?? '', 10)
  if (!Number.isInteger(id)) throw new UserError('Invalid report ID.')
  const report = ctx.store.report(id)
  if (!report) throw new UserError('That report no longer exists.')

  if (action === 'claim') {
    ctx.store.claimReport(id, interaction.user.id)
    if (report.status === 'open') {
      const reporter = await interaction.client.users.fetch(report.reporter_id).catch(() => null)
      await reporter
        ?.send(`A moderator has picked up your report #${report.id} in **${guild.name}**.`)
        .catch(() => null)
    }
  } else if (action === 'resolve') {
    ctx.store.resolveReport(id, interaction.user.id)
    if (report.status !== 'resolved') {
      const reporter = await interaction.client.users.fetch(report.reporter_id).catch(() => null)
      await reporter?.send(`Your report #${report.id} in **${guild.name}** has been resolved.`).catch(() => null)
    }
  } else {
    throw new UserError('Unknown report action.')
  }

  const updated = ctx.store.report(id)
  if (updated) await ctx.moderation.refreshReport(guild, updated)
  await respond(interaction, `Report #${id} ${action === 'claim' ? 'claimed' : 'resolved'}.`)
}

export async function handleAppealButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  if (!canModerate(interaction)) throw new UserError('You need Moderate Members to review appeals.')
  const id = Number.parseInt(interaction.customId.split(':')[3] ?? '', 10)
  if (!Number.isInteger(id)) throw new UserError('Invalid appeal ID.')
  const appeal = ctx.store.appeal(id)
  if (!appeal) throw new UserError('That appeal no longer exists.')
  ctx.store.resolveAppeal(id, interaction.user.id)
  const updated = ctx.store.appeal(id)
  if (updated) await ctx.moderation.refreshAppeal(guild, updated)
  const member = await interaction.client.users.fetch(appeal.member_id).catch(() => null)
  await member?.send(`Your appeal #${appeal.id} in **${guild.name}** has been reviewed.`).catch(() => null)
  await respond(interaction, `Appeal #${id} marked reviewed.`)
}

export async function handleSuggestionApprovalButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  requireGuild(interaction)
  if (!canApproveSuggestion(interaction, ctx))
    throw new UserError('Only the configured project owner can approve this build.')
  const [, , action, threadId] = interaction.customId.split(':')
  if (!threadId || !['approve', 'reject'].includes(action ?? '')) throw new UserError('Invalid approval action.')
  const status = action === 'approve' ? 'approved' : 'rejected'
  await ctx.community.resolveApproval(threadId, status, interaction.user.id, 'Decided in Discord.')
  await respond(interaction, status === 'approved' ? 'Approved. The build can start.' : 'Declined.')
}

export async function handleSuggestModal(interaction: ModalSubmitInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const key = `suggest.last:${interaction.user.id}`
  if (withinCooldown(ctx, key, SUGGEST_COOLDOWN_MS)) {
    throw new UserError('You just submitted a suggestion. Give the moderators a moment before sending another.')
  }
  const draft = {
    title: interaction.fields.getTextInputValue('title'),
    request: interaction.fields.getTextInputValue('request'),
    detail: interaction.fields.getTextInputValue('detail') || undefined,
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const result = await ctx.community.createSuggestion(guild, interaction.user.id, draft)
  markCooldown(ctx, key)
  await interaction.editReply({ content: `Thanks. Your suggestion is here: <#${result.threadId}>` })
}
