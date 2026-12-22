import { EmbedBuilder, MessageFlags, type ChatInputCommandInteraction } from 'discord.js'
import type { AnnouncementKind } from '../announce'
import { auditGuild } from '../doctor'
import { parseSourcesHealth } from '../sources-client'
import { truncate } from '../util/text'
import { absoluteUrl, describeSourcesResult, requireGuild, respond, type AppContext } from './shared'
import { UserError } from '../util/errors'

export async function handleSetup(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const result = await ctx.setup.setupGuild(guild)
  const embed = new EmbedBuilder()
    .setTitle(result.failed.length > 0 ? 'Setup finished with errors' : 'Setup complete')
    .setDescription(
      [
        `Created: ${result.created.length}`,
        `Updated: ${result.updated.length}`,
        `Reused: ${result.reused.length}`,
        `Failed: ${result.failed.length}`,
        `Warnings: ${result.warnings.length}`,
        `AutoMod: ${result.autoModRules.length}`,
      ].join(' · '),
    )
    .setColor(result.failed.length > 0 ? 0xf85149 : result.warnings.length > 0 ? 0xd29922 : 0x2ea44f)
  if (result.failed.length > 0) {
    embed.addFields({
      name: 'Failed',
      value: truncate(result.failed.map((item) => `${item.entity}: ${item.error}`).join('\n'), 1024),
    })
  }
  if (result.warnings.length > 0) {
    embed.addFields({ name: 'Warnings', value: truncate(result.warnings.join('\n'), 1024) })
  }
  await interaction.editReply({ embeds: [embed] })
}

export async function handleDoctor(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const checks = await auditGuild(guild, ctx.loaded, ctx.config, ctx.store)
  const failed = checks.filter((check) => check.status === 'fail')
  const warnings = checks.filter((check) => check.status === 'warn')
  const lines = checks.map((check) => {
    const label = check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL'
    const fix = check.fix ? `\n  fix: ${check.fix}` : ''
    return `${label} **${check.name}** — ${check.detail}${fix}`
  })
  const embed = new EmbedBuilder()
    .setTitle('Server doctor')
    .setDescription(truncate(lines.join('\n'), 4000))
    .setFooter({ text: `${checks.length} checks · ${failed.length} failed · ${warnings.length} warnings` })
    .setColor(failed.length > 0 ? 0xf85149 : warnings.length > 0 ? 0xd29922 : 0x2ea44f)
  await interaction.editReply({ embeds: [embed] })
}

export async function handleStatus(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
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
      { name: 'Announcements', value: String(ctx.store.announcementCount()), inline: true },
    )
    .setColor(0x2f81f7)

  if (ctx.sources) {
    const health = parseSourcesHealth((await ctx.sources.health()).body)
    const queue = health.queue
    embed.addFields({
      name: 'Sources',
      value: health.ok
        ? [
            `${health.sources ?? 0} source(s), ${health.digests ?? 0} digest(s)`,
            queue ? `queue: ${queue.pending} pending · ${queue.dead} dead` : '',
            health.lastPollAt ? `last poll: <t:${Math.floor(Date.parse(health.lastPollAt) / 1000)}:R>` : '',
          ]
            .filter(Boolean)
            .join('\n')
        : `unreachable: ${health.error ?? ctx.config.sourcesUrl}`,
    })
  }

  await respond(interaction, '', [embed])
}

export async function handleRoles(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const warnings: string[] = []
  const ids = await ctx.setup.postRoleMenus(guild, warnings, true)
  await interaction.editReply({
    content: `Reposted ${Object.keys(ids).length} role menu(s).${warnings.length ? `\n${warnings.join('\n')}` : ''}`,
  })
}

export async function handleAnnounce(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  const guild = requireGuild(interaction)
  const title = interaction.options.getString('title', true)
  const summary = interaction.options.getString('summary', true)
  const url = interaction.options.getString('url') ?? undefined
  const image = interaction.options.getString('image') ?? undefined
  const channelKey = interaction.options.getString('channel') ?? 'announcements'
  const kind = (interaction.options.getString('kind') ?? 'announcement') as AnnouncementKind
  const thread = interaction.options.getBoolean('thread') ?? false
  const mention = interaction.options.getRole('mention')
  if (!ctx.loaded.channels.has(channelKey)) throw new UserError(`Unknown channel key "${channelKey}".`)
  if (url) absoluteUrl(url, 'URL')
  if (image) absoluteUrl(image, 'image URL')
  let roleKey: string | undefined
  if (mention) {
    for (const [key] of ctx.loaded.roles) {
      if (ctx.store.managed('role', key) === mention.id) roleKey = key
    }
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const result = await ctx.announcements.post(guild, { title, summary, url, image, channelKey, kind, thread, roleKey })
  await interaction.editReply({
    content: result.skipped
      ? 'That announcement was already posted.'
      : `Posted: ${result.url}${result.threadId ? `\nThread: <#${result.threadId}>` : ''}`,
  })
}

export async function handleDigest(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!ctx.sources) throw new UserError('No sources bridge is configured (set SOURCES_URL).')
  const id = interaction.options.getString('id') ?? undefined
  const preview = interaction.options.getBoolean('preview') ?? false
  const days = interaction.options.getInteger('days') ?? undefined
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const result = await ctx.sources.digest({ id, preview, days })
  await interaction.editReply({ content: describeSourcesResult(result, preview ? 'Digest preview' : 'Digest') })
}

export async function handleSync(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!ctx.sources) throw new UserError('No sources bridge is configured (set SOURCES_URL).')
  const source = interaction.options.getString('source') ?? 'all'
  const backfill = interaction.options.getBoolean('backfill') ?? false
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const result = await ctx.sources.sync({ source, backfill })
  await interaction.editReply({ content: describeSourcesResult(result, 'Sync') })
}

export async function handleQueue(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!ctx.sources) throw new UserError('No sources bridge is configured (set SOURCES_URL).')
  const action = interaction.options.getString('action', true)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  if (action === 'flush') {
    const result = await ctx.sources.flush({})
    await interaction.editReply({ content: describeSourcesResult(result, 'Queue flush') })
    return
  }
  const health = parseSourcesHealth((await ctx.sources.health()).body)
  await interaction.editReply({
    content: health.ok
      ? `Queue: ${health.queue?.pending ?? 0} pending, ${health.queue?.sent ?? 0} sent, ${health.queue?.dead ?? 0} dead.`
      : `Sources unreachable: ${health.error ?? 'unknown error'}`,
  })
}
