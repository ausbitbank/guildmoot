import { EmbedBuilder, PermissionFlagsBits, type ChatInputCommandInteraction, type Guild } from 'discord.js'
import { hasPermission, requireGuild, respond, type AppContext } from './shared'
import { loadScheduleFile, previewSchedule, schedulePath } from '../schedule'
import { UserError } from '../util/errors'
import { truncate } from '../util/text'

function isStaffOrManager(interaction: ChatInputCommandInteraction): boolean {
  return (
    hasPermission(interaction, PermissionFlagsBits.ModerateMembers) ||
    hasPermission(interaction, PermissionFlagsBits.ManageGuild)
  )
}

export async function handleAudit(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!isStaffOrManager(interaction)) {
    throw new UserError('You need Moderate Members or Manage Server to read the audit log.')
  }
  const member = interaction.options.getUser('member')
  const action = interaction.options.getString('action')?.trim() || undefined
  const days = Math.max(1, Math.min(365, interaction.options.getInteger('days') ?? 7))
  const limit = Math.max(1, Math.min(100, interaction.options.getInteger('limit') ?? 25))
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const rows = member
    ? (ctx.store.auditForMember?.(member.id, 100) ?? [])
        .filter((row) => row.created_at >= since)
        .filter((row) => !action || row.action === action)
        .slice(0, limit)
    : (ctx.store.auditSince?.(since, { action, limit }) ?? [])
  if (rows.length === 0) {
    await respond(interaction, 'No audit entries match those filters.')
    return
  }
  const lines = rows.slice(0, 40).map((row) => {
    const detail = row.detail ? truncate(row.detail.replace(/\s+/g, ' '), 180) : ''
    const target = row.target_id ? ` → <@${row.target_id}>` : ''
    return `\`${row.created_at.slice(0, 16).replace('T', ' ')}\` **${row.action}** by <@${row.actor_id}>${target}${detail ? ` — ${detail}` : ''}`
  })
  const embed = new EmbedBuilder()
    .setTitle(`Audit log · last ${days} day${days === 1 ? '' : 's'}`)
    .setDescription(truncate(lines.join('\n'), 4000))
    .setFooter({ text: `${rows.length} entr${rows.length === 1 ? 'y' : 'ies'} shown · content is never stored` })
    .setColor(0x2f81f7)
  await respond(interaction, '', [embed])
}

function isoWeekKey(date: Date): string {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export function buildRecapSummary(
  ctx: AppContext,
  guild: Guild,
  days: number,
  nowMs = Date.now(),
): { summary: string; empty: boolean } {
  const since = new Date(nowMs - days * 86_400_000).toISOString()
  const solved = (ctx.store.helpSince?.('1970-01-01T00:00:00.000Z') ?? []).filter(
    (record) => record.solved_at && record.solved_at >= since,
  )
  const events = ctx.store.suggestionEventsSince?.(since, 200) ?? []
  const joins = ctx.store.joinsSince?.(since) ?? 0
  const warnings = ctx.store.warningsSince?.(since) ?? 0
  if (solved.length === 0 && events.length === 0 && joins === 0 && warnings === 0) {
    return { summary: '', empty: true }
  }
  const sections: string[] = []
  sections.push(
    `**${days} day${days === 1 ? '' : 's'} at a glance** · ${joins} join${joins === 1 ? '' : 's'} · ${solved.length} solved help thread${solved.length === 1 ? '' : 's'} · ${events.length} suggestion update${events.length === 1 ? '' : 's'} · ${warnings} warning${warnings === 1 ? '' : 's'}`,
  )
  if (solved.length > 0) {
    const lines = solved
      .slice(0, 10)
      .map(
        (record) => `- [${truncate(record.title, 100)}](https://discord.com/channels/${guild.id}/${record.thread_id})`,
      )
    sections.push(`**Solved help threads**\n${lines.join('\n')}`)
  }
  if (events.length > 0) {
    const lines = events.slice(0, 10).map((event) => {
      const from = event.from_status ?? 'new'
      const link = `https://discord.com/channels/${guild.id}/${event.thread_id}`
      const title = truncate(event.title ?? 'Suggestion', 100)
      return `- [${title}](${link}): ${from} → ${event.to_status}${event.note ? ` (${truncate(event.note, 80)})` : ''}`
    })
    sections.push(`**Suggestion movement**\n${lines.join('\n')}`)
  }
  const cadence = ctx.loaded.preset.cadence ?? []
  if (cadence.length > 0) {
    const line = cadence
      .slice(0, 4)
      .map((item) => `${item.when}: ${item.action}`)
      .join(' · ')
    sections.push(`**Cadence** · ${line}`)
  }
  return { summary: truncate(sections.join('\n\n'), 2000), empty: false }
}

export async function handleRecap(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!isStaffOrManager(interaction)) {
    throw new UserError('You need Moderate Members or Manage Server to post a recap.')
  }
  const guild = requireGuild(interaction)
  const days = Math.max(1, Math.min(30, interaction.options.getInteger('days') ?? 7))
  const { summary, empty } = buildRecapSummary(ctx, guild, days)
  if (empty) {
    await respond(interaction, 'Nothing happened in that window, so I skipped the recap.')
    return
  }
  const weekKey = isoWeekKey(new Date())
  try {
    const result = await ctx.announcements.post(guild, {
      title: 'Community recap',
      summary,
      kind: 'digest',
      channelKey: 'announcements',
      source: 'recap',
      externalId: weekKey,
    })
    if (result.skipped) {
      await respond(interaction, `This week's recap (${weekKey}) was already posted.`)
      return
    }
    ctx.store.addAudit?.({
      actorId: interaction.user.id,
      action: 'recap.post',
      detail: { weekKey, days },
    })
    await respond(interaction, `Posted the ${days}-day recap for ${weekKey}.`)
  } catch (error) {
    throw new UserError(error instanceof Error ? error.message : String(error))
  }
}

function roleKeyForRole(ctx: AppContext, roleId: string): string | undefined {
  for (const [key, id] of ctx.store.managedIds('role')) {
    if (id === roleId) return key
  }
  return undefined
}

export async function handleEvent(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!isStaffOrManager(interaction)) {
    throw new UserError('You need Moderate Members or Manage Server to manage events.')
  }
  const guild = requireGuild(interaction)
  const subcommand = interaction.options.getSubcommand(true)
  if (subcommand === 'create') {
    const title = interaction.options.getString('title', true).trim()
    if (!title || title.length > 200) throw new UserError('Event title must be 1-200 characters.')
    const startsRaw = interaction.options.getString('starts', true).trim()
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(startsRaw) || Number.isNaN(Date.parse(startsRaw))) {
      throw new UserError('starts must be an ISO timestamp, for example 2026-12-31T18:00:00Z.')
    }
    const startsAt = new Date(startsRaw).toISOString()
    const durationMinutes = Math.max(5, Math.min(1440, interaction.options.getInteger('duration') ?? 60))
    const description = interaction.options.getString('description')?.trim() ?? undefined
    const channelKey = interaction.options.getString('channel')?.trim() || 'events'
    if (!/^[a-z0-9-]+$/.test(channelKey)) {
      throw new UserError('channel must be a lowercase channel key, for example events.')
    }
    const role = interaction.options.getRole('role')
    let roleKey: string | undefined
    if (role) {
      roleKey = roleKeyForRole(ctx, role.id)
      if (!roleKey) throw new UserError('Choose a role managed by this preset.')
    }
    const event = ctx.store.createEvent({
      title,
      startsAt,
      durationMinutes,
      description,
      channelKey,
      roleKey,
      createdBy: interaction.user.id,
    })
    ctx.store.addAudit?.({
      actorId: interaction.user.id,
      action: 'event.create',
      detail: { eventId: event.id, title, startsAt, channelKey },
    })
    const embed = new EmbedBuilder()
      .setTitle(`Event #${event.id} scheduled`)
      .setDescription(`**${title}** starts <t:${Math.floor(Date.parse(startsAt) / 1000)}:F>.`)
      .addFields(
        { name: 'Duration', value: `${durationMinutes} minutes`, inline: true },
        { name: 'Channel', value: `#${channelKey}`, inline: true },
        ...(roleKey ? [{ name: 'Reminder role', value: roleKey, inline: true }] : []),
      )
      .setColor(0x2f81f7)
    await respond(interaction, '', [embed])
    return
  }
  if (subcommand === 'list') {
    const events = ctx.store.listEvents(true)
    if (events.length === 0) {
      await respond(interaction, 'No upcoming events are scheduled.')
      return
    }
    const lines = events.slice(0, 15).map((event) => {
      const stamp = Math.floor(Date.parse(event.starts_at) / 1000)
      return `- **#${event.id} ${event.title}** · <t:${stamp}:F> · ${event.duration_minutes}m · #${event.channel_key}`
    })
    const embed = new EmbedBuilder()
      .setTitle('Upcoming events')
      .setDescription(truncate(lines.join('\n'), 4000))
      .setColor(0x2f81f7)
    await respond(interaction, '', [embed])
    return
  }
  if (subcommand === 'cancel') {
    const id = interaction.options.getInteger('id', true)
    const existing = ctx.store.event(id)
    if (!existing) throw new UserError(`Event #${id} was not found.`)
    if (!ctx.store.cancelEvent(id)) throw new UserError(`Event #${id} is already canceled.`)
    ctx.store.addAudit?.({
      actorId: interaction.user.id,
      action: 'event.cancel',
      detail: { eventId: id, title: existing.title },
    })
    await respond(interaction, `Canceled event #${id} (${existing.title}).`)
    return
  }
  throw new UserError('Unknown event action.')
}

export async function runEventAnnouncements(ctx: AppContext, nowMs = Date.now()): Promise<{ posted: number }> {
  let posted = 0
  const events = ctx.store.listEvents(false)
  if (events.length === 0) return { posted }
  const guild =
    ctx.client.guilds.cache.get(ctx.config.guildId) ??
    (await ctx.client.guilds.fetch(ctx.config.guildId).catch(() => null))
  if (!guild) return { posted }
  for (const event of events) {
    if (event.canceled_at) continue
    const starts = Date.parse(event.starts_at)
    if (!Number.isFinite(starts)) continue
    const reminderAt = starts - 30 * 60_000
    try {
      if (!event.reminded_at && nowMs >= reminderAt && nowMs < starts) {
        const minutes = Math.max(1, Math.round((starts - nowMs) / 60_000))
        const result = await ctx.announcements.post(guild, {
          title: `Reminder: ${event.title}`,
          summary: truncate(
            `Starts in about ${minutes} minutes${event.description ? `.\n\n${event.description}` : '.'}`,
            2000,
          ),
          kind: 'event',
          channelKey: event.channel_key,
          roleKey: event.role_key ?? undefined,
          source: 'event',
          externalId: `event:${event.id}:reminder`,
        })
        ctx.store.markEventReminded(event.id)
        if (!result.skipped) posted += 1
      }
      if (!event.started_at && nowMs >= starts) {
        const result = await ctx.announcements.post(guild, {
          title: `${event.title} is starting now`,
          summary: truncate(
            event.description || `The event starts now and runs for ${event.duration_minutes} minutes.`,
            2000,
          ),
          kind: 'event',
          channelKey: event.channel_key,
          roleKey: event.role_key ?? undefined,
          source: 'event',
          externalId: `event:${event.id}:start`,
        })
        ctx.store.markEventStarted(event.id)
        if (!result.skipped) posted += 1
      }
    } catch (error) {
      ctx.log.warn(`Event #${event.id} announcement failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { posted }
}

export async function handleInvites(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!isStaffOrManager(interaction)) {
    throw new UserError('You need Moderate Members or Manage Server to read invite attribution.')
  }
  const days = Math.max(1, Math.min(90, interaction.options.getInteger('days') ?? 7))
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const rows = ctx.store.joinAttributionSince(since)
  if (rows.length === 0) {
    await respond(interaction, `No attributed joins in the last ${days} day${days === 1 ? '' : 's'}.`)
    return
  }
  const byChannel = new Map<string, number>()
  for (const row of rows) {
    const key = row.channel_id ?? 'unknown'
    byChannel.set(key, (byChannel.get(key) ?? 0) + row.joins)
  }
  const lines = rows.slice(0, 25).map((row) => {
    const invite = row.invite_code ? `\`${row.invite_code}\`` : 'unknown invite'
    const inviter = row.inviter_id ? ` by <@${row.inviter_id}>` : ''
    const channel = row.channel_id ? ` in <#${row.channel_id}>` : ''
    return `- ${invite}${inviter}${channel} · **${row.joins}** join${row.joins === 1 ? '' : 's'}`
  })
  const channelSummary = [...byChannel.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([channel, count]) => `${channel === 'unknown' ? 'unknown' : `<#${channel}>`}: ${count}`)
    .join(' · ')
  const embed = new EmbedBuilder()
    .setTitle(`Invite attribution · last ${days} day${days === 1 ? '' : 's'}`)
    .setDescription(truncate(lines.join('\n'), 4000))
    .addFields({ name: 'By channel', value: truncate(channelSummary, 1024) })
    .setFooter({ text: 'Aggregated only; no member records are shown.' })
    .setColor(0x2f81f7)
  await respond(interaction, '', [embed])
}

export async function handleSchedule(interaction: ChatInputCommandInteraction, ctx: AppContext): Promise<void> {
  if (!hasPermission(interaction, PermissionFlagsBits.ManageGuild)) {
    throw new UserError('You need Manage Server to preview scheduled posts.')
  }
  const subcommand = interaction.options.getSubcommand(true)
  if (subcommand !== 'preview') throw new UserError('Unknown schedule action.')
  const loaded = loadScheduleFile(schedulePath(ctx.loaded), ctx.loaded)
  if (loaded.entries.length === 0) {
    const note =
      loaded.problems.length > 0
        ? ` ${loaded.problems.length} invalid entr${loaded.problems.length === 1 ? 'y was' : 'ies were'} ignored; check the startup warnings.`
        : ''
    await respond(interaction, `No valid schedule entries configured in schedule.json.${note}`)
    return
  }
  const lines = previewSchedule(loaded.entries, ctx.loaded)
  const note =
    loaded.problems.length > 0
      ? `\n\n${loaded.problems.length} invalid entr${loaded.problems.length === 1 ? 'y' : 'ies'} ignored.`
      : ''
  await respond(
    interaction,
    truncate(`Next scheduled posts:\n${lines.map((line) => `- ${line}`).join('\n')}${note}`, 1900),
  )
}
