import {
  ActionRowBuilder,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js'
import { faqChoices, parseFaq } from '../faq'
import { entryLabel, lookupChoices, resolveLookup } from '../lookup'
import { entryEmbed, listEmbed, missEmbed } from '../lookupView'
import { linkChannels, truncate } from '../util/text'
import { channelMentions, helpText, respond, type AppContext } from './shared'
import { UserError } from '../util/errors'

export async function handleLookup(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const dataset = ctx.loaded.reference
  if (!dataset) throw new UserError('This server has no reference dataset configured.')
  const term = interaction.options.getString('term', true)
  const result = resolveLookup(dataset.entries, term)
  if (result.kind === 'entry') {
    await respond(interaction, '', [entryEmbed(result.entry, dataset)], false)
    return
  }
  if (result.kind === 'list') {
    await respond(interaction, '', [listEmbed(term, result.entries, dataset)], false)
    return
  }
  await respond(interaction, '', [missEmbed(term, dataset)], false)
}

export async function handleHelp(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  await respond(interaction, helpText(ctx))
}

export async function handleRules(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const rules = ctx.loaded.copy.get('rules')
  await respond(
    interaction,
    rules ? truncate(linkChannels(rules, channelMentions(ctx)), 2000) : 'No rules copy is configured.',
  )
}

export async function handleFaq(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const copy = ctx.loaded.copy.get('faq')
  if (!copy) throw new UserError('This server has no FAQ configured.')
  const entries = parseFaq(copy)
  if (entries.length === 0) throw new UserError('The FAQ copy has no questions yet.')
  const select = new StringSelectMenuBuilder()
    .setCustomId('gw:faq')
    .setPlaceholder('Choose a question')
    .addOptions(
      faqChoices(entries).map((choice) =>
        new StringSelectMenuOptionBuilder().setLabel(choice.label).setValue(choice.value),
      ),
    )
  const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)
  const embed = new EmbedBuilder()
    .setTitle('Frequently asked questions')
    .setDescription('Pick a question to see a short answer.')
    .setColor(0x2f81f7)
  await interaction.reply({ embeds: [embed], components: [row], flags: MessageFlags.Ephemeral }).catch(() => null)
}

export async function handleAbout(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const lines = [
    `This server is running **Guildmoot** with the **${ctx.loaded.preset.name}** preset.`,
    'Guildmoot is an open design kit for Discord communities: presets, moderation policy, and agent prompts.',
  ]
  if (ctx.config.sourceUrl) lines.push(`Source: ${ctx.config.sourceUrl}`)
  await respond(interaction, lines.join('\n'))
}

export async function handleStats(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const stats = ctx.community.stats(7)
  const embed = new EmbedBuilder()
    .setTitle('Community activity · last 7 days')
    .addFields(
      { name: 'Joins', value: String(stats.joins), inline: true },
      { name: 'Help posts', value: `${stats.helpSolved} solved / ${stats.helpPosts}`, inline: true },
      { name: 'Suggestions', value: String(stats.suggestions), inline: true },
      { name: 'Warnings', value: String(stats.warnings), inline: true },
      { name: 'Open reports', value: String(stats.openReports), inline: true },
    )
    .setColor(0x2f81f7)
  await respond(interaction, '', [embed])
}

export async function handleAutocomplete(interaction: AutocompleteInteraction, ctx: AppContext): Promise<void> {
  const dataset = ctx.loaded.reference
  if (!dataset) {
    await interaction.respond([]).catch(() => null)
    return
  }
  const focused = interaction.options.getFocused(true)
  if (focused.name !== 'term') {
    await interaction.respond([]).catch(() => null)
    return
  }
  const choices = lookupChoices(dataset.entries, String(focused.value ?? '')).map((entry) => ({
    name: truncate(entryLabel(entry) ? `${entry.title} — ${entryLabel(entry)}` : entry.title, 100),
    value: truncate(entry.id, 100),
  }))
  await interaction.respond(choices).catch(() => null)
}
