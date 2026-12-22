import {
  ActionRowBuilder,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js'
import { parseFaq, refreshCopy } from '../faq'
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
  refreshCopy(ctx.loaded, ['faq'], ctx.log)
  const copy = ctx.loaded.copy.get('faq')
  if (!copy) throw new UserError('This server has no FAQ configured.')
  const entry = parseFaq(copy).find((item) => item.id === interaction.values[0])
  if (!entry) throw new UserError('That question is no longer available.')
  await respond(interaction, '', [faqEmbed(entry)])
}

function memberRoleIds(interaction: ButtonInteraction): string[] {
  const member = interaction.member
  if (!member || !('roles' in member)) return []
  const roles = member.roles
  if (Array.isArray(roles)) return roles
  if (roles && typeof roles === 'object' && 'cache' in roles) {
    const cache = roles.cache
    if (cache && typeof cache.keys === 'function') return [...cache.keys()]
  }
  return []
}

export async function handleHelpClaimButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  const threadId = interaction.customId.split(':').slice(3).join(':')
  if (!threadId) throw new UserError('Invalid help thread.')
  const allowed = canModerate(interaction) || ctx.community.hasHelperRole(memberRoleIds(interaction))
  if (!allowed) throw new UserError('You need Moderate Members or a helper role to claim help threads.')
  const message = await ctx.community.claimHelpThread(threadId, interaction.user.id)
  await respond(interaction, message)
}

export async function handleAutomodButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  if (!canModerate(interaction)) throw new UserError('You need Moderate Members to review AutoMod alerts.')
  const [, , rawVerdict, rawId] = interaction.customId.split(':')
  const eventId = Number.parseInt(rawId ?? '', 10)
  if (!Number.isInteger(eventId)) throw new UserError('Invalid AutoMod event.')
  if (rawVerdict !== 'false-positive' && rawVerdict !== 'good-catch') throw new UserError('Unknown AutoMod verdict.')
  const event = ctx.store.automodEvent(eventId)
  if (!event) throw new UserError('That AutoMod event no longer exists.')
  if (event.verdict) throw new UserError('This AutoMod alert already has a verdict.')
  const verdict = rawVerdict === 'false-positive' ? 'false_positive' : 'good_catch'
  ctx.store.setAutomodVerdict(eventId, verdict, interaction.user.id)
  ctx.store.addAudit?.({
    actorId: interaction.user.id,
    action: 'automod.verdict',
    targetId: event.member_id,
    detail: { eventId, ruleName: event.rule_name, verdict },
  })
  const tally = ctx.store.automodRuleStats().find((rule) => rule.ruleName === event.rule_name)
  const original = interaction.message.embeds[0]
  const embed = original
    ? EmbedBuilder.from(original)
    : new EmbedBuilder().setTitle('AutoMod action').setDescription(`Rule **${event.rule_name}** triggered.`)
  embed
    .addFields(
      { name: 'Verdict', value: verdict === 'false_positive' ? 'False positive' : 'Good catch', inline: true },
      { name: 'Reviewed by', value: `<@${interaction.user.id}>`, inline: true },
      ...(tally
        ? [
            {
              name: 'Rule tally',
              value: `${tally.total} alert${tally.total === 1 ? '' : 's'} · ${tally.falsePositives} false positive${tally.falsePositives === 1 ? '' : 's'} · ${tally.goodCatches} good catch${tally.goodCatches === 1 ? '' : 'es'}`,
              inline: false,
            },
          ]
        : []),
    )
    .setColor(verdict === 'false_positive' ? 0x8c97a2 : 0x59d39a)
  await interaction.message.edit({ embeds: [embed], components: [] }).catch(() => null)
  await respond(interaction, verdict === 'false_positive' ? 'Marked as a false positive.' : 'Marked as a good catch.')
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
    ctx.store.addAudit({
      actorId: interaction.user.id,
      action: 'report.claim',
      targetId: report.target_id,
      detail: { reportId: report.id },
      discordMessageId: report.message_id ?? undefined,
    })
    if (report.status === 'open') {
      const reporter = await interaction.client.users.fetch(report.reporter_id).catch(() => null)
      await reporter
        ?.send(`A moderator has picked up your report #${report.id} in **${guild.name}**.`)
        .catch(() => null)
    }
  } else if (action === 'resolve') {
    const modal = new ModalBuilder()
      .setCustomId(`gw:report:resolve-modal:${id}`)
      .setTitle(`Resolve report #${id}`)
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(
          new TextInputBuilder()
            .setCustomId('note')
            .setLabel('Outcome note for the reporter')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(500)
            .setRequired(true),
        ),
      )
    await interaction.showModal(modal)
    return
  } else {
    throw new UserError('Unknown report action.')
  }

  const updated = ctx.store.report(id)
  if (updated) await ctx.moderation.refreshReport(guild, updated)
  await respond(interaction, `Report #${id} claimed.`)
}

export async function handleReportModal(interaction: ModalSubmitInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  if (!canModerate(interaction)) throw new UserError('You need Moderate Members to manage reports.')
  const id = Number.parseInt(interaction.customId.split(':')[3] ?? '', 10)
  if (!Number.isInteger(id)) throw new UserError('Invalid report ID.')
  const report = ctx.store.report(id)
  if (!report) throw new UserError('That report no longer exists.')
  const note = interaction.fields.getTextInputValue('note').trim().slice(0, 500)
  ctx.store.resolveReport(id, interaction.user.id, note)
  ctx.store.addAudit({
    actorId: interaction.user.id,
    action: 'report.resolve',
    targetId: report.target_id,
    detail: { reportId: report.id, note },
    discordMessageId: report.message_id ?? undefined,
  })
  const updated = ctx.store.report(id)
  if (updated) await ctx.moderation.refreshReport(guild, updated)
  if (report.status !== 'resolved') {
    const reporter = await interaction.client.users.fetch(report.reporter_id).catch(() => null)
    await reporter
      ?.send(`Your report #${report.id} in **${guild.name}** has been resolved.${note ? `\nNote: ${note}` : ''}`)
      .catch(() => null)
  }
  await respond(interaction, `Report #${id} resolved.`)
}

export async function handleAppealButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  if (!canModerate(interaction)) throw new UserError('You need Moderate Members to review appeals.')
  const id = Number.parseInt(interaction.customId.split(':')[3] ?? '', 10)
  if (!Number.isInteger(id)) throw new UserError('Invalid appeal ID.')
  const appeal = ctx.store.appeal(id)
  if (!appeal) throw new UserError('That appeal no longer exists.')
  const modal = new ModalBuilder()
    .setCustomId(`gw:appeal:review-modal:${id}`)
    .setTitle(`Review appeal #${id}`)
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('outcome')
          .setLabel('Outcome')
          .setPlaceholder('upheld, reduced, or reversed')
          .setStyle(TextInputStyle.Short)
          .setMinLength(2)
          .setMaxLength(20)
          .setRequired(true),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('note')
          .setLabel('Short note for the member')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(500)
          .setRequired(false),
      ),
    )
  await interaction.showModal(modal)
}

export async function handleAppealModal(interaction: ModalSubmitInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  if (!canModerate(interaction)) throw new UserError('You need Moderate Members to review appeals.')
  const id = Number.parseInt(interaction.customId.split(':')[3] ?? '', 10)
  if (!Number.isInteger(id)) throw new UserError('Invalid appeal ID.')
  const appeal = ctx.store.appeal(id)
  if (!appeal) throw new UserError('That appeal no longer exists.')
  const rawOutcome = interaction.fields.getTextInputValue('outcome').trim().toLowerCase()
  if (!['upheld', 'reduced', 'reversed'].includes(rawOutcome)) {
    throw new UserError('Outcome must be upheld, reduced, or reversed.')
  }
  const outcome = rawOutcome as 'upheld' | 'reduced' | 'reversed'
  const note = interaction.fields.getTextInputValue('note').trim().slice(0, 500)
  const recusal = ctx.moderation.recusalNotice(appeal.member_id, interaction.user.id)
  ctx.store.resolveAppeal(id, interaction.user.id, outcome, note)
  ctx.store.addAudit({
    actorId: interaction.user.id,
    action: 'appeal.resolve',
    targetId: appeal.member_id,
    detail: { appealId: appeal.id, outcome, note, recusal },
    discordMessageId: appeal.message_id ?? undefined,
  })
  const updated = ctx.store.appeal(id)
  if (updated) {
    await ctx.moderation.refreshAppeal(guild, updated)
    ctx.log[recusal ? 'warn' : 'info']('Appeal reviewed', {
      appealId: id,
      reviewer: interaction.user.id,
      outcome,
      recusal,
    })
  }
  const member = await interaction.client.users.fetch(appeal.member_id).catch(() => null)
  const labels: Record<string, string> = {
    upheld: 'The original action was upheld.',
    reduced: 'The action was reduced.',
    reversed: 'The action was reversed.',
  }
  const outcomeText = `${labels[outcome]}${note ? ` Note: ${note}` : ''}`
  await member
    ?.send(`Your appeal #${appeal.id} in **${guild.name}** has been reviewed.\n${outcomeText}`)
    .catch(() => null)
  await respond(interaction, `Appeal #${id} resolved as ${outcome}.`)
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
  const similar = result.similar ?? []
  const links =
    similar.length > 0
      ? `\nSimilar open suggestions:\n${similar.map((item) => `- <#${item.threadId}> (${item.title})`).join('\n')}`
      : ''
  await interaction.editReply({ content: `Thanks. Your suggestion is here: <#${result.threadId}>${links}` })
}
