import {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type Interaction,
  type NewsChannel,
  type StringSelectMenuInteraction,
  type TextBasedChannel,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js'
import type { AnnouncementKind, AnnouncementService } from './announce'
import type { Config } from './config'
import type { CommunityService } from './community'
import type { Logger } from './logger'
import { entryLabel, lookupChoices, resolveLookup } from './lookup'
import { entryEmbed, listEmbed, missEmbed } from './lookup-view'
import type { ModerationService } from './moderation'
import type { LoadedPreset } from './preset'
import type { SetupService } from './setup'
import type { Store } from './store'
import type { MenuKind } from './types'
import { linkChannels, parseDuration, truncate } from './util/text'

export interface AppContext {
  config: Config
  loaded: LoadedPreset
  store: Store
  log: Logger
  setup: SetupService
  moderation: ModerationService
  community: CommunityService
  announcements: AnnouncementService
  startedAt: number
}

type WritableChannel = TextChannel | NewsChannel | ThreadChannel

function isWritable(channel: TextBasedChannel | null): boolean {
  return Boolean(
    channel &&
      (channel.type === ChannelType.GuildText ||
        channel.type === ChannelType.GuildAnnouncement ||
        channel.type === ChannelType.PublicThread),
  )
}

function canModerate(interaction: Interaction): boolean {
  const permissions = (interaction as { memberPermissions?: { has(bit: bigint): boolean } }).memberPermissions
  return Boolean(
    permissions?.has(PermissionFlagsBits.ModerateMembers) || permissions?.has(PermissionFlagsBits.Administrator),
  )
}

function channelMentions(ctx: AppContext): Map<string, string> {
  const map = new Map<string, string>()
  for (const [key, id] of ctx.store.managedIds('channel')) {
    const spec = ctx.loaded.channels.get(key)
    if (spec) map.set(spec.name, id)
  }
  return map
}

async function respond(interaction: Interaction, content: string, embeds: EmbedBuilder[] = [], ephemeral = true): Promise<void> {
  if (!interaction.isRepliable()) return
  const state = interaction as Interaction & { deferred?: boolean; replied?: boolean }
  const payload = { content, embeds }
  if (state.deferred || state.replied) {
    await interaction.editReply(payload).catch(() => null)
  } else {
    await interaction.reply({ ...payload, flags: ephemeral ? MessageFlags.Ephemeral : undefined }).catch(() => null)
  }
}

function requireGuild(interaction: Interaction): Guild {
  if (!interaction.guild) throw new Error('This command only works in the configured server.')
  return interaction.guild
}

function helpText(ctx: AppContext): string {
  const rules = ctx.store.managed('channel', ctx.loaded.preset.onboarding.rulesChannel)
  const help = ctx.store.managed('channel', 'help')
  const suggestions = ctx.store.managed('channel', 'suggestions')
  const parts = [
    rules ? `Read the rules in <#${rules}>.` : 'Read the rules first.',
    help ? `Ask a question in <#${help}>.` : 'Ask a question in the support channel.',
    suggestions ? `Suggest a change in <#${suggestions}>.` : '',
    ctx.loaded.reference ? 'Look up a building, good, or rule with `/lookup`.' : '',
    'Use `/report` for a private report to the moderators.',
  ].filter(Boolean)
  return parts.join('\n')
}

async function handleCommand(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const name = interaction.commandName

  if (name === 'lookup') {
    const dataset = ctx.loaded.reference
    if (!dataset) throw new Error('This server has no reference dataset configured.')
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
    return
  }

  if (name === 'setup') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    const result = await ctx.setup.setupGuild(guild)
    const embed = new EmbedBuilder()
      .setTitle('Setup complete')
      .setDescription(
        [
          `Created: ${result.created.length}`,
          `Reused: ${result.reused.length}`,
          `Warnings: ${result.warnings.length}`,
          `AutoMod: ${result.autoModRules.length}`,
        ].join(' · '),
      )
      .setColor(result.warnings.length > 0 ? 0xd29922 : 0x2ea44f)
    if (result.warnings.length > 0) {
      embed.addFields({ name: 'Warnings', value: truncate(result.warnings.join('\n'), 1024) })
    }
    await interaction.editReply({ embeds: [embed] })
    return
  }

  if (name === 'status') {
    const reports = ctx.store.reportCounts()
    const stats = ctx.store.stats(7)
    const uptime = Math.floor((Date.now() - ctx.startedAt) / 1000)
    const lockdown = ctx.store.get('moderation.lockdown')
    const embed = new EmbedBuilder()
      .setTitle('Guildmoot status')
      .addFields(
        { name: 'Preset', value: `${ctx.loaded.preset.name} (\`${ctx.loaded.preset.id}\`)` },
        { name: 'Uptime', value: `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m`, inline: true },
        { name: 'Channels', value: String(ctx.store.managedIds('channel').size), inline: true },
        { name: 'Roles', value: String(ctx.store.managedIds('role').size), inline: true },
        { name: 'Open reports', value: String(reports.open), inline: true },
        { name: 'Handled reports', value: String(reports.handled), inline: true },
        { name: 'Warnings (7d)', value: String(stats.warnings), inline: true },
        { name: 'Lockdown', value: lockdown ? 'active' : 'none', inline: true },
      )
      .setColor(0x2f81f7)
    await respond(interaction, '', [embed])
    return
  }

  if (name === 'roles') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    const warnings: string[] = []
    const ids = await ctx.setup.postRoleMenus(guild, warnings)
    await interaction.editReply({
      content: `Reposted ${Object.keys(ids).length} role menu(s).${warnings.length ? `\n${warnings.join('\n')}` : ''}`,
    })
    return
  }

  if (name === 'announce') {
    const title = interaction.options.getString('title', true)
    const summary = interaction.options.getString('summary', true)
    const url = interaction.options.getString('url') ?? undefined
    const channelKey = interaction.options.getString('channel') ?? 'announcements'
    const kind = (interaction.options.getString('kind') ?? 'announcement') as AnnouncementKind
    const thread = interaction.options.getBoolean('thread') ?? false
    const mention = interaction.options.getRole('mention')
    if (!ctx.loaded.channels.has(channelKey)) throw new Error(`Unknown channel key "${channelKey}".`)
    if (url) {
      try {
        new URL(url)
      } catch {
        throw new Error('The URL must be absolute, for example https://example.com/post')
      }
    }
    let roleKey: string | undefined
    if (mention) {
      for (const [key] of ctx.loaded.roles) {
        if (ctx.store.managed('role', key) === mention.id) roleKey = key
      }
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    const result = await ctx.announcements.post(guild, { title, summary, url, channelKey, kind, thread, roleKey })
    await interaction.editReply({
      content: result.skipped
        ? 'That announcement was already posted.'
        : `Posted: ${result.url}${result.threadId ? `\nThread: <#${result.threadId}>` : ''}`,
    })
    return
  }

  if (name === 'help') {
    await respond(interaction, helpText(ctx))
    return
  }

  if (name === 'rules') {
    const rules = ctx.loaded.copy.get('rules')
    await respond(interaction, rules ? truncate(linkChannels(rules, channelMentions(ctx)), 2000) : 'No rules copy is configured.')
    return
  }

  if (name === 'report') {
    const target = interaction.options.getUser('member', true)
    if (target.id === interaction.user.id) throw new Error('You cannot report yourself.')
    const reason = interaction.options.getString('reason', true)
    const link = interaction.options.getString('link') ?? undefined
    const report = ctx.store.createReport({
      reporterId: interaction.user.id,
      targetId: target.id,
      reason,
      link,
    })
    await ctx.moderation.postReport(guild, report)
    await respond(interaction, `Report #${report.id} sent to the moderators.`)
    return
  }

  if (name === 'appeal') {
    const reason = interaction.options.getString('reason', true)
    const appeal = ctx.store.createAppeal({
      memberId: interaction.user.id,
      action: 'Moderation action',
      reason,
    })
    await ctx.moderation.postAppeal(guild, appeal)
    await respond(interaction, `Appeal #${appeal.id} sent to the moderators.`)
    return
  }

  if (name === 'solved') {
    const channel = interaction.channel
    if (!channel?.isThread()) throw new Error('Use `/solved` inside a help thread.')
    const message = await ctx.community.markHelpSolved(channel, interaction.user.id, canModerate(interaction))
    await respond(interaction, message)
    return
  }

  if (name === 'suggestion') {
    const channel = interaction.channel
    if (!channel?.isThread()) throw new Error('Use `/suggestion` inside a suggestion thread.')
    const status = interaction.options.getString('status', true)
    const note = interaction.options.getString('note') ?? undefined
    await ctx.community.setSuggestionStatus(channel, status, note)
    await respond(interaction, `Suggestion moved to **${status}**.`)
    return
  }

  if (name === 'warn') {
    const target = interaction.options.getUser('member', true)
    const reason = interaction.options.getString('reason', true)
    const result = await ctx.moderation.warn(guild, target.id, interaction.user.id, reason)
    await respond(interaction, `Warning #${result.id} logged. ${target.username} now has ${result.count}.`)
    return
  }

  if (name === 'warnings') {
    const target = interaction.options.getUser('member', true)
    await respond(interaction, '', [ctx.moderation.warningsEmbed(target.id)])
    return
  }

  if (name === 'timeout') {
    const target = interaction.options.getUser('member', true)
    const duration = interaction.options.getString('duration', true)
    const reason = interaction.options.getString('reason') ?? 'No reason provided'
    await ctx.moderation.timeout(guild, target.id, interaction.user.id, parseDuration(duration), reason)
    await respond(interaction, `Timed out ${target.username} for ${duration}.`)
    return
  }

  if (name === 'purge') {
    const channel = interaction.channel
    if (!isWritable(channel)) throw new Error('This channel does not support purging.')
    const count = interaction.options.getInteger('count', true)
    const target = interaction.options.getUser('member')
    const deleted = await ctx.moderation.purge(channel as WritableChannel, count, target?.id)
    await respond(interaction, `Deleted ${deleted} message(s).`)
    return
  }

  if (name === 'slowmode') {
    const channel = interaction.channel
    if (!isWritable(channel)) throw new Error('This channel does not support slowmode.')
    const seconds = interaction.options.getInteger('seconds', true)
    await ctx.moderation.slowmode(channel as WritableChannel, seconds)
    await respond(interaction, seconds === 0 ? 'Slowmode disabled.' : `Slowmode set to ${seconds}s.`)
    return
  }

  if (name === 'lockdown' || name === 'unlock') {
    const scope = (interaction.options.getString('scope') ?? 'community') as 'community' | 'support' | 'all'
    const reason = interaction.options.getString('reason') ?? 'Not given'
    const changed =
      name === 'lockdown'
        ? await ctx.moderation.lockdown(guild, scope, reason)
        : await ctx.moderation.unlock(guild, scope)
    await respond(
      interaction,
      changed.length > 0
        ? `${name === 'lockdown' ? 'Locked' : 'Unlocked'}: ${changed.map((value) => `#${value}`).join(', ')}`
        : 'No channels matched that scope.',
    )
    return
  }

  if (name === 'stats') {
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
    return
  }

  if (name === 'about') {
    const lines = [
      `This server is running **Guildmoot** with the **${ctx.loaded.preset.name}** preset.`,
      'Guildmoot is an open design kit for Discord communities: presets, moderation policy, and agent prompts.',
    ]
    if (ctx.config.sourceUrl) lines.push(`Source: ${ctx.config.sourceUrl}`)
    await respond(interaction, lines.join('\n'))
    return
  }

  throw new Error(`Unknown command "${name}".`)
}

async function handleRoleMenu(interaction: StringSelectMenuInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const kind = interaction.customId.split(':')[2] as MenuKind
  const member = await guild.members.fetch(interaction.user.id).catch(() => null)
  if (!member) throw new Error('Could not resolve your member record.')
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
      throw new Error(`I cannot manage **${role.name}** because my role is not above it. Move the bot role higher.`)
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

async function handleAutocomplete(interaction: AutocompleteInteraction, ctx: AppContext): Promise<void> {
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

async function handleReportButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {  const guild = requireGuild(interaction)
  if (!canModerate(interaction)) throw new Error('You need Moderate Members to manage reports.')
  const [, , action, idRaw] = interaction.customId.split(':')
  const id = Number.parseInt(idRaw ?? '', 10)
  if (!Number.isInteger(id)) throw new Error('Invalid report ID.')
  const report = ctx.store.report(id)
  if (!report) throw new Error('That report no longer exists.')

  if (action === 'claim') {
    ctx.store.claimReport(id, interaction.user.id)
  } else if (action === 'resolve') {
    ctx.store.resolveReport(id, interaction.user.id)
    const reporter = await interaction.client.users.fetch(report.reporter_id).catch(() => null)
    await reporter
      ?.send(`Your report #${report.id} in **${guild.name}** has been resolved.`)
      .catch(() => null)
  } else {
    throw new Error('Unknown report action.')
  }

  const updated = ctx.store.report(id)
  if (updated) await ctx.moderation.refreshReport(guild, updated)
  await respond(interaction, `Report #${id} ${action === 'claim' ? 'claimed' : 'resolved'}.`)
}

async function handleAppealButton(interaction: ButtonInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  if (!canModerate(interaction)) throw new Error('You need Moderate Members to review appeals.')
  const id = Number.parseInt(interaction.customId.split(':')[3] ?? '', 10)
  if (!Number.isInteger(id)) throw new Error('Invalid appeal ID.')
  const appeal = ctx.store.appeal(id)
  if (!appeal) throw new Error('That appeal no longer exists.')
  ctx.store.resolveAppeal(id, interaction.user.id)
  const updated = ctx.store.appeal(id)
  if (updated) await ctx.moderation.refreshAppeal(guild, updated)
  const member = await interaction.client.users.fetch(appeal.member_id).catch(() => null)
  await member?.send(`Your appeal #${appeal.id} in **${guild.name}** has been reviewed.`).catch(() => null)
  await respond(interaction, `Appeal #${id} marked reviewed.`)
}

export async function handleInteraction(interaction: Interaction, ctx: AppContext): Promise<void> {
  try {
    if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction, ctx)
      return
    }
    if (interaction.isChatInputCommand()) {
      await handleCommand(interaction, ctx)
      return
    }
    if (interaction.isStringSelectMenu() && interaction.customId.startsWith('gw:roles:')) {
      await handleRoleMenu(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:report:')) {
      await handleReportButton(interaction, ctx)
      return
    }
    if (interaction.isButton() && interaction.customId.startsWith('gw:appeal:')) {
      await handleAppealButton(interaction, ctx)
      return
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    ctx.log.error(`Interaction failed: ${message}`)
    await respond(interaction, `Something went wrong: ${message}`)
  }
}
