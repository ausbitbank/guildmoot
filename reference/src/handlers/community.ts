import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
} from 'discord.js'
import { canModerate, requireGuild, respond, SUGGEST_COOLDOWN_MS, withinCooldown, type AppContext } from './shared'
import { UserError } from '../util/errors'

export async function handleSuggest(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (withinCooldown(ctx, `suggest.last:${interaction.user.id}`, SUGGEST_COOLDOWN_MS)) {
    throw new UserError('You just submitted a suggestion. Give the moderators a moment before sending another.')
  }
  const modal = new ModalBuilder().setCustomId('gw:suggest').setTitle('Suggest an improvement')
  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('title')
        .setLabel('Short title')
        .setStyle(TextInputStyle.Short)
        .setMaxLength(90)
        .setRequired(true),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('request')
        .setLabel('What would you like?')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000)
        .setRequired(true),
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId('detail')
        .setLabel('Anything else? (optional)')
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000)
        .setRequired(false),
    ),
  )
  await interaction.showModal(modal)
}

export async function handleSolved(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const channel = interaction.channel
  if (!channel?.isThread()) throw new UserError('Use `/solved` inside a help thread.')
  const message = await ctx.community.markHelpSolved(channel, interaction.user.id, canModerate(interaction))
  await respond(interaction, message)
}

export async function handleSuggestion(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const channel = interaction.channel
  if (!channel?.isThread()) throw new UserError('Use `/suggestion` inside a suggestion thread.')
  const status = interaction.options.getString('status', true)
  const note = interaction.options.getString('note') ?? undefined
  await ctx.community.setSuggestionStatus(channel, status, note, guild, interaction.user.id)
  await respond(interaction, `Suggestion moved to **${status}**.`)
}
