import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  type APIEmbed,
  type Guild,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js'
import { truncate } from '../util/text'
import type { CommunityContext } from './context'
import { applyStatusTag, channelId } from './tags'
import { SUGGESTION_STATUSES, type SuggestionStatus } from './statuses'
import { UserError } from '../util/errors'

export interface SuggestionDraft {
  title: string
  request: string
  detail?: string
}

export interface SuggestionView {
  id: string
  threadId: string
  title: string
  status: string
  authorId: string
  channelId: string
  createdAt: string
  updatedAt: string
  url: string
  body: string
  snippet: string
  approval: {
    status: 'pending' | 'approved' | 'rejected'
    decisionId: string | null
    resolvedBy: string | null
    note: string | null
  } | null
}

export interface SuggestionComment {
  content?: string
  embed?: APIEmbed
  status?: string
}

function suggestionBody(draft: SuggestionDraft): string {
  // One line is enough. The request is the wish; gathering evidence is the
  // system's job, so no problem statement or audience justification is asked
  // for here. The author is named in createSuggestion, because the post itself
  // is authored by the bot and must not read as the bot speaking in first
  // person.
  const parts = [draft.request.trim()]
  if (draft.detail?.trim()) parts.push(`**More context**\n${draft.detail.trim()}`)
  return truncate(parts.join('\n\n'), 1900)
}

export async function createSuggestion(
  ctx: CommunityContext,
  guild: Guild,
  authorId: string,
  draft: SuggestionDraft,
): Promise<{ threadId: string; url: string }> {
  const suggestionsId = channelId(ctx, 'suggestions')
  if (!suggestionsId) throw new UserError('This server has no suggestion channel configured.')
  const channel = await ctx.client.channels.fetch(suggestionsId).catch(() => null)
  if (!channel) throw new UserError('The suggestion channel no longer exists. Run `/setup`.')

  // The thread is authored by the bot, so attribute the report at the top and
  // notify the author. Without this the post reads as the bot speaking in
  // first person and the confirmation is easy to miss.
  const content = `**Suggestion from <@${authorId}>**\n\n${suggestionBody(draft)}`
  const name = truncate(draft.title.trim() || 'Suggestion', 90)
  let thread: ThreadChannel | null = null

  if (channel.type === ChannelType.GuildForum) {
    const ideaTag = channel.availableTags.find((tag) => tag.name.toLowerCase() === 'idea')
    thread = await channel.threads.create({
      name,
      message: { content, allowedMentions: { users: [authorId] } },
      appliedTags: ideaTag ? [ideaTag.id] : [],
      reason: 'Suggestion from /suggest',
    })
  } else if (channel.type === ChannelType.GuildText) {
    const message = await (channel as TextChannel).send({
      content: `**${name}**\n\n${content}`,
      allowedMentions: { users: [authorId] },
    })
    thread = await message.startThread({ name, reason: 'Suggestion from /suggest' }).catch(() => null)
  }

  if (!thread) throw new UserError('I could not start a suggestion thread here.')

  ctx.store.createSuggestion({ threadId: thread.id, channelId: suggestionsId, authorId, title: name })
  ctx.log.info(`Created suggestion thread ${thread.id} for ${authorId}`)
  return { threadId: thread.id, url: `https://discord.com/channels/${guild.id}/${thread.id}` }
}

/**
 * Read suggestion threads for an external integration. The body comes from
 * the thread starter message; the store keeps the workflow state.
 */
export async function listSuggestions(ctx: CommunityContext, sinceIso: string, limit = 50): Promise<SuggestionView[]> {
  const records = ctx.store
    .suggestionsSince(sinceIso)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, Math.max(1, Math.min(100, limit)))
  const out: SuggestionView[] = []
  for (const record of records) {
    let body = ''
    try {
      const channel = await ctx.client.channels.fetch(record.thread_id)
      if (channel?.isThread()) {
        const starter = await channel.fetchStarterMessage().catch(() => null)
        const embed = starter?.embeds?.[0]
        body = String(starter?.content || embed?.description || '').trim()
      }
    } catch {
      // The thread may be archived or deleted. Keep the stored workflow row.
    }
    const approval = ctx.store.suggestionApproval(record.thread_id)
    out.push({
      id: record.thread_id,
      threadId: record.thread_id,
      title: record.title,
      status: record.status,
      authorId: record.author_id,
      channelId: record.channel_id,
      createdAt: record.created_at,
      updatedAt: record.updated_at,
      url: `https://discord.com/channels/${record.guild_id}/${record.thread_id}`,
      body,
      snippet: truncate(body, 800),
      approval: approval
        ? {
            status: approval.status,
            decisionId: approval.decision_id,
            resolvedBy: approval.resolved_by,
            note: approval.note,
          }
        : null,
    })
  }
  return out
}

/** Post an external update into a suggestion thread, e.g. from a growth loop. */
export async function commentSuggestion(
  ctx: CommunityContext,
  threadId: string,
  comment: SuggestionComment,
): Promise<string> {
  const suggestionsId = channelId(ctx, 'suggestions')
  if (!suggestionsId) throw new UserError('This server has no suggestion channel configured.')
  const channel = await ctx.client.channels.fetch(threadId).catch(() => null)
  if (!channel || !channel.isThread() || channel.parentId !== suggestionsId) {
    throw new UserError('Suggestion thread not found in the suggestions channel.')
  }
  const content = comment.content?.trim() || undefined
  const embeds = comment.embed ? [EmbedBuilder.from(comment.embed)] : []
  if (!content && embeds.length === 0) throw new UserError('A comment or embed is required.')
  if (comment.status !== undefined) {
    const status = comment.status.toLowerCase()
    if (!SUGGESTION_STATUSES.has(status)) throw new UserError('Unknown suggestion status.')
    ctx.store.setSuggestionStatus(channel.id, status as SuggestionStatus)
    await applyStatusTag(channel, status)
    if (status === 'shipped') {
      await announceShipped(ctx, channel.guild, channel, content).catch((error: unknown) => {
        ctx.log.warn(`Could not announce shipped suggestion: ${String(error)}`)
      })
    }
  }
  await channel.send({ content, embeds, allowedMentions: { parse: [] } })
  return channel.id
}

export async function setSuggestionStatus(
  ctx: CommunityContext,
  thread: ThreadChannel,
  status: string,
  note?: string,
  guild?: Guild,
): Promise<void> {
  const suggestionsId = channelId(ctx, 'suggestions')
  if (!suggestionsId || thread.parentId !== suggestionsId)
    throw new UserError('Use `/suggestion` inside a suggestion thread.')
  if (!SUGGESTION_STATUSES.has(status)) throw new UserError('Unknown suggestion status.')
  ctx.store.setSuggestionStatus(thread.id, status as SuggestionStatus)
  await applyStatusTag(thread, status)
  const message = note?.trim() ? `Status: **${status}**. ${note.trim()}` : `Status: **${status}**.`
  await thread.send({ content: message }).catch(() => null)

  if (status === 'shipped' && guild) {
    await announceShipped(ctx, guild, thread, note).catch((error: unknown) => {
      ctx.log.warn(`Could not announce shipped suggestion: ${String(error)}`)
    })
  }
}

/** Ask the project owner to approve or decline the build in the thread. */
export async function requestApproval(
  ctx: CommunityContext,
  threadId: string,
  input: { decisionId?: string; summary?: string; rationale?: string; progress?: string; kind?: string },
): Promise<ReturnType<CommunityContext['store']['suggestionApproval']>> {
  const suggestionsId = channelId(ctx, 'suggestions')
  if (!suggestionsId) throw new UserError('This server has no suggestion channel configured.')
  const channel = await ctx.client.channels.fetch(threadId).catch(() => null)
  if (!channel || !channel.isThread() || channel.parentId !== suggestionsId) {
    throw new UserError('Suggestion thread not found in the suggestions channel.')
  }
  const record = ctx.store.requestSuggestionApproval({ threadId: channel.id, ...input })
  if (!record || record.status !== 'pending' || record.message_id) return record

  const embed = new EmbedBuilder()
    .setTitle(`Approval needed: ${truncate(channel.name, 200)}`)
    .setColor(0xe7b24c)
    .setDescription(input.summary ? truncate(input.summary, 1500) : 'A plan is ready for review.')
    .addFields(
      { name: 'Why', value: truncate(input.rationale || 'The plan is ready for a decision.', 1024), inline: false },
      ...(input.progress ? [{ name: 'Progress', value: truncate(input.progress, 500), inline: false }] : []),
    )
    .setFooter({ text: 'Guildmoot · owner approval' })
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`gw:approval:approve:${channel.id}`)
      .setLabel(input.kind === 'operator' ? 'Approve step' : input.kind === 'park' ? 'Acknowledge' : 'Approve build')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`gw:approval:reject:${channel.id}`)
      .setLabel('Decline')
      .setStyle(ButtonStyle.Secondary),
  )
  const message = await channel.send({ embeds: [embed], components: [row], allowedMentions: { parse: [] } })
  ctx.store.setSuggestionApprovalMessage(channel.id, message.id)
  return ctx.store.suggestionApproval(channel.id)
}

/** Record an owner decision and close the approval prompt. */
export async function resolveApproval(
  ctx: CommunityContext,
  threadId: string,
  status: 'approved' | 'rejected',
  resolvedBy: string,
  note?: string,
): Promise<ReturnType<CommunityContext['store']['suggestionApproval']>> {
  const suggestionsId = channelId(ctx, 'suggestions')
  if (!suggestionsId) throw new UserError('This server has no suggestion channel configured.')
  const channel = await ctx.client.channels.fetch(threadId).catch(() => null)
  if (!channel || !channel.isThread() || channel.parentId !== suggestionsId) {
    throw new UserError('Suggestion thread not found in the suggestions channel.')
  }
  const existing = ctx.store.suggestionApproval(channel.id)
  if (!existing || existing.status === status) return existing
  ctx.store.resolveSuggestionApproval(channel.id, status, resolvedBy, note)
  const record = ctx.store.suggestionApproval(channel.id)
  if (record?.message_id) {
    const message = await channel.messages.fetch(record.message_id).catch(() => null)
    if (message) {
      const embed = EmbedBuilder.from(message.embeds[0] ?? new EmbedBuilder().setTitle('Approval needed'))
        .setColor(status === 'approved' ? 0x59d39a : 0x8c97a2)
        .setDescription(status === 'approved' ? 'Approved for build.' : 'Declined.')
      await message.edit({ embeds: [embed], components: [] }).catch(() => null)
    }
  }
  const actor = /^\d{15,22}$/.test(resolvedBy) ? `<@${resolvedBy}>` : resolvedBy
  const content = status === 'approved' ? `Approved by ${actor}.` : `Declined by ${actor}.${note ? ` ${note}` : ''}`
  await channel.send({ content, allowedMentions: { parse: [] } }).catch(() => null)
  return record
}

/** Posts a shipped suggestion to the announcement channel once, with the updates ping when present. */
export async function announceShipped(
  ctx: CommunityContext,
  guild: Guild,
  thread: ThreadChannel,
  note?: string,
): Promise<boolean> {
  if (!channelId(ctx, 'announcements')) return false
  const externalId = `${thread.id}:shipped`
  if (ctx.store.wasAnnounced('suggestion', externalId)) return false

  const updatesRole = ctx.store.managed('role', 'updates')
  const url = `https://discord.com/channels/${guild.id}/${thread.id}`
  const summary = truncate(
    [note?.trim(), `Suggested and tracked in <#${channelId(ctx, 'suggestions')}>.`].filter(Boolean).join('\n\n'),
    2000,
  )
  const result = await ctx.announcements.post(guild, {
    title: thread.name,
    summary,
    url,
    kind: 'announcement',
    channelKey: 'announcements',
    roleKey: updatesRole ? 'updates' : undefined,
    source: 'suggestion',
    externalId,
  })
  if (!result.skipped) ctx.log.info(`Announced shipped suggestion ${thread.id}`)
  return !result.skipped
}
