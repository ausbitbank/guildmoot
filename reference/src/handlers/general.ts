import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js'
import { FAQ_PAGE_SIZE, faqChoices, parseFaq, refreshCopy, type FaqEntry } from '../faq'
import { entryLabel, lookupChoices, resolveLookup } from '../lookup'
import { entryEmbed, listEmbed, missEmbed } from '../lookupView'
import { linkChannels, truncate } from '../util/text'
import { channelMentions, faqEmbed, helpText, respond, type AppContext, type ResponseRow } from './shared'
import { UserError } from '../util/errors'

export function faqEntries(ctx: AppContext): FaqEntry[] {
  refreshCopy(ctx.loaded, ['faq'], ctx.log)
  const copy = ctx.loaded.copy.get('faq')
  return copy ? parseFaq(copy) : []
}

export function faqPageView(
  ctx: AppContext,
  entries: FaqEntry[],
  pageRaw = 0,
): { embeds: EmbedBuilder[]; components: ResponseRow[] } {
  const pages = Math.max(1, Math.ceil(entries.length / FAQ_PAGE_SIZE))
  const page = Math.max(0, Math.min(pages - 1, Number.isFinite(pageRaw) ? Math.floor(pageRaw) : 0))
  const slice = entries.slice(page * FAQ_PAGE_SIZE, (page + 1) * FAQ_PAGE_SIZE)
  const select = new StringSelectMenuBuilder()
    .setCustomId('gw:faq')
    .setPlaceholder('Choose a question')
    .addOptions(
      faqChoices(slice, FAQ_PAGE_SIZE).map((choice) =>
        new StringSelectMenuOptionBuilder().setLabel(choice.label).setValue(choice.value),
      ),
    )
  const selectRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)
  const buttons = new ActionRowBuilder<ButtonBuilder>()
  if (page > 0) {
    buttons.addComponents(
      new ButtonBuilder()
        .setCustomId(`gw:faq:page:${page - 1}`)
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary),
    )
  }
  if (page < pages - 1) {
    buttons.addComponents(
      new ButtonBuilder()
        .setCustomId(`gw:faq:page:${page + 1}`)
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary),
    )
  }
  buttons.addComponents(
    new ButtonBuilder().setCustomId('gw:faq:none').setLabel("My question isn't here").setStyle(ButtonStyle.Primary),
  )
  const embed = new EmbedBuilder()
    .setTitle('Frequently asked questions')
    .setDescription(
      pages > 1
        ? `Pick a question to see a short answer. Page ${page + 1} of ${pages}.`
        : 'Pick a question to see a short answer.',
    )
    .setColor(0x2f81f7)
  const components: ResponseRow[] = [selectRow, buttons]
  return { embeds: [embed], components }
}

export function faqRoutingContent(ctx: AppContext): string {
  const help = ctx.store.managed('channel', 'help')
  const suggestions = ctx.store.managed('channel', 'suggestions')
  const lines = [
    help ? `Ask in <#${help}> and include what you tried and expected.` : '',
    suggestions ? `Have a suggestion instead? Use \`/suggest\` or post in <#${suggestions}>.` : '',
  ].filter(Boolean)
  return lines.length > 0
    ? lines.join('\n')
    : 'Ask a moderator for help, or use `/suggest` when suggestions are enabled.'
}

function helpComponents(ctx: AppContext, guildId: string | undefined): ResponseRow[] {
  const buttons: ButtonBuilder[] = []
  const channelUrl = (id: string | undefined) =>
    guildId && id ? `https://discord.com/channels/${guildId}/${id}` : undefined
  const rulesId = ctx.store.managed('channel', ctx.loaded.preset.onboarding.rulesChannel)
  const rulesUrl = channelUrl(rulesId)
  if (rulesUrl) {
    buttons.push(new ButtonBuilder().setLabel('Rules').setStyle(ButtonStyle.Link).setURL(rulesUrl))
  }
  if (ctx.loaded.copy.get('faq')) {
    buttons.push(new ButtonBuilder().setCustomId('gw:faq:open').setLabel('FAQ').setStyle(ButtonStyle.Primary))
  }
  const roleMenuUrl = channelUrl(ctx.store.managed('channel', ctx.loaded.preset.onboarding.roleMenuChannel))
  if (roleMenuUrl) {
    buttons.push(new ButtonBuilder().setLabel('Roles').setStyle(ButtonStyle.Link).setURL(roleMenuUrl))
  }
  const helpUrl = channelUrl(ctx.store.managed('channel', 'help'))
  if (helpUrl) {
    buttons.push(new ButtonBuilder().setLabel('Help').setStyle(ButtonStyle.Link).setURL(helpUrl))
  }
  let languagesId = ctx.store.managed('channel', 'languages') ?? ctx.store.managed('channel', 'language')
  if (!languagesId) {
    for (const [key, spec] of ctx.loaded.channels) {
      if (/language/i.test(`${key} ${spec.name}`)) {
        languagesId = ctx.store.managed('channel', key)
        if (languagesId) break
      }
    }
  }
  const languagesUrl = channelUrl(languagesId)
  if (languagesUrl) {
    buttons.push(new ButtonBuilder().setLabel('Languages').setStyle(ButtonStyle.Link).setURL(languagesUrl))
  }
  if (buttons.length === 0) return []
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons.slice(0, 5))]
}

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
  const copy = ctx.loaded.copy.get('help')
  const raw = copy ? linkChannels(copy, channelMentions(ctx)) : helpText(ctx)
  const text = truncate(raw.replace(/@(everyone|here)/gi, '@\u200b$1'), 2000)
  await respond(interaction, text, [], true, helpComponents(ctx, interaction.guildId ?? ctx.config.guildId))
}

export async function handleRules(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const rules = ctx.loaded.copy.get('rules')
  await respond(
    interaction,
    rules ? truncate(linkChannels(rules, channelMentions(ctx)), 2000) : 'No rules copy is configured.',
  )
}

export async function handleFaq(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!ctx.loaded.copy.has('faq')) throw new UserError('This server has no FAQ configured.')
  const entries = faqEntries(ctx)
  if (entries.length === 0) throw new UserError('The FAQ copy has no questions yet.')
  const search = interaction.options.getString('search')
  if (search) {
    const needle = search.trim().toLowerCase()
    const entry =
      entries.find((item) => item.id === search) ??
      entries.find((item) => item.question.toLowerCase().includes(needle) || item.answer.toLowerCase().includes(needle))
    if (!entry) throw new UserError('No FAQ entry matches that search.')
    await respond(interaction, '', [faqEmbed(entry)])
    return
  }
  const view = faqPageView(ctx, entries, 0)
  await interaction
    .reply({ embeds: view.embeds, components: view.components, flags: MessageFlags.Ephemeral })
    .catch(() => null)
}

export async function handleFaqButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  const parts = interaction.customId.split(':')
  const action = parts[2] ?? ''
  if (action === 'none') {
    const guildId = interaction.guildId ?? ctx.config.guildId
    const buttons = new ActionRowBuilder<ButtonBuilder>()
    const channelButton = (label: string, key: string) => {
      const id = ctx.store.managed('channel', key)
      if (!id || !guildId) return
      buttons.addComponents(
        new ButtonBuilder()
          .setLabel(label)
          .setStyle(ButtonStyle.Link)
          .setURL(`https://discord.com/channels/${guildId}/${id}`),
      )
    }
    channelButton('Ask for help', 'help')
    channelButton('Share a suggestion', 'suggestions')
    const components: ResponseRow[] = buttons.components.length > 0 ? [buttons] : []
    await respond(interaction, faqRoutingContent(ctx), [], true, components)
    return
  }
  if (!ctx.loaded.copy.has('faq')) throw new UserError('This server has no FAQ configured.')
  const entries = faqEntries(ctx)
  if (entries.length === 0) throw new UserError('The FAQ copy has no questions yet.')
  if (action === 'open') {
    const view = faqPageView(ctx, entries, 0)
    await respond(interaction, '', view.embeds, true, view.components)
    return
  }
  if (action === 'page') {
    const page = Number.parseInt(parts[3] ?? '0', 10)
    const view = faqPageView(ctx, entries, Number.isInteger(page) ? page : 0)
    await interaction.update({ embeds: view.embeds, components: view.components }).catch(() => null)
    return
  }
  throw new UserError('Unknown FAQ action.')
}

export async function handleAbout(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const lines = [
    `This server is running **Guildmoot** with the **${ctx.loaded.preset.name}** preset.`,
    'Guildmoot is an open design kit for Discord communities: presets, moderation policy, and agent prompts.',
  ]
  if (ctx.config.sourceUrl) lines.push(`Source: ${ctx.config.sourceUrl}`)
  await respond(interaction, lines.join('\n'))
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) return 'n/a'
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  if (seconds < 86_400) return `${(seconds / 3600).toFixed(1)}h`
  return `${(seconds / 86_400).toFixed(1)}d`
}

export async function handleStats(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const stats = ctx.community.stats(7)
  const noisy = ctx.store.noisyAutomodRules()
  const reportLine = [
    `${stats.openReports} open`,
    `${stats.unclaimedReports} unclaimed`,
    stats.oldestReportAgeHours !== null ? `oldest ${stats.oldestReportAgeHours}h` : '',
    stats.reportFirstResponseSeconds !== null
      ? `first response ${formatDuration(stats.reportFirstResponseSeconds)}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const helpLine = [
    `${stats.helpSolved} solved / ${stats.helpPosts} posts`,
    stats.helpFirstResponseSeconds !== null
      ? `first response ${formatDuration(stats.helpFirstResponseSeconds)} (${stats.helpFirstResponses})`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const embed = new EmbedBuilder()
    .setTitle('Community activity · last 7 days')
    .addFields(
      { name: 'Joins', value: String(stats.joins), inline: true },
      { name: 'Help posts', value: helpLine, inline: false },
      { name: 'Suggestions', value: String(stats.suggestions), inline: true },
      { name: 'Stale suggestions', value: String(stats.staleSuggestions), inline: true },
      { name: 'Warnings', value: String(stats.warnings), inline: true },
      { name: 'Reports', value: reportLine, inline: false },
      ...(noisy.length > 0
        ? [
            {
              name: 'Noisy AutoMod rules',
              value: truncate(
                noisy
                  .slice(0, 5)
                  .map((rule) => `${rule.ruleName}: ${rule.falsePositives} false positives / ${rule.total} alerts`)
                  .join('\n'),
                1024,
              ),
              inline: false,
            },
          ]
        : []),
    )
    .setColor(0x2f81f7)
  await respond(interaction, '', [embed])
}

export async function handleAutocomplete(interaction: AutocompleteInteraction, ctx: AppContext): Promise<void> {
  const focused = interaction.options.getFocused(true)
  if (focused.name === 'search') {
    const query = String(focused.value ?? '').toLowerCase()
    const entries = faqEntries(ctx)
      .filter((entry) => `${entry.question} ${entry.answer}`.toLowerCase().includes(query))
      .slice(0, 25)
      .map((entry) => ({ name: truncate(entry.question, 100), value: entry.id }))
    await interaction.respond(entries).catch(() => null)
    return
  }
  const dataset = ctx.loaded.reference
  if (!dataset) {
    await interaction.respond([]).catch(() => null)
    return
  }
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
