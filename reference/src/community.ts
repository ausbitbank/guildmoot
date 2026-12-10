import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  type APIEmbed,
  type Client,
  type Guild,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { Stats, Store } from './store'
import { nowIso } from './util/time'
import { truncate } from './util/text'

const SUGGESTION_STATUSES = new Set(['idea', 'planned', 'shipped', 'declined'])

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

export class CommunityService {
  constructor(
    private readonly client: Client,
    private readonly config: Config,
    private readonly loaded: LoadedPreset,
    private readonly store: Store,
    private readonly log: Logger,
  ) {}

  private channelId(key: string): string | undefined {
    return this.store.managed('channel', key)
  }

  private async addTag(thread: ThreadChannel, name: string): Promise<void> {
    const parent = thread.parent
    if (!parent || parent.type !== ChannelType.GuildForum) return
    const tag = parent.availableTags.find((item) => item.name.toLowerCase() === name.toLowerCase())
    if (!tag || thread.appliedTags.includes(tag.id)) return
    await thread.setAppliedTags([...thread.appliedTags, tag.id]).catch(() => null)
  }

  async onThreadCreate(thread: ThreadChannel): Promise<void> {
    if (thread.ownerId === this.client.user?.id) return
    const helpId = this.channelId('help')
    const suggestionsId = this.channelId('suggestions')
    const authorId = thread.ownerId ?? 'unknown'
    const createdAt = thread.createdAt?.toISOString() ?? nowIso()

    if (helpId && thread.parentId === helpId) {
      this.store.registerHelpThread({
        threadId: thread.id,
        channelId: helpId,
        authorId,
        title: thread.name,
        createdAt,
      })
      await this.addTag(thread, 'question')
      this.log.info(`Registered help thread ${thread.id}`)
    }

    if (suggestionsId && thread.parentId === suggestionsId) {
      this.store.createSuggestion({ threadId: thread.id, channelId: suggestionsId, authorId, title: thread.name })
      await this.addTag(thread, 'idea')
      this.log.info(`Registered suggestion thread ${thread.id}`)
    }
  }

  async markHelpSolved(thread: ThreadChannel, userId: string, canModerate: boolean): Promise<string> {
    const helpId = this.channelId('help')
    if (!helpId || thread.parentId !== helpId) throw new Error('Use `/solved` inside a help thread.')
    const record = this.store.helpThread(thread.id)
    if (!record) {
      this.store.registerHelpThread({
        threadId: thread.id,
        channelId: helpId,
        authorId: thread.ownerId ?? 'unknown',
        title: thread.name,
        createdAt: thread.createdAt?.toISOString() ?? nowIso(),
      })
    }
    if (!canModerate && thread.ownerId !== userId) {
      throw new Error('Only the person who opened the thread or a moderator can mark it solved.')
    }
    this.store.markHelpSolved(thread.id)
    await this.addTag(thread, 'solved')
    const parent = thread.parent
    if (parent?.type === ChannelType.GuildForum) {
      const solved = parent.availableTags.find((tag) => tag.name.toLowerCase() === 'solved')
      const question = parent.availableTags.find((tag) => tag.name.toLowerCase() === 'question')
      if (solved) {
        const tags = thread.appliedTags.filter((id) => id !== question?.id)
        await thread.setAppliedTags([...new Set([...tags, solved.id])]).catch(() => null)
      }
    } else if (!thread.name.startsWith('✅ ')) {
      await thread.setName(`✅ ${thread.name}`.slice(0, 100)).catch(() => null)
    }
    await thread.send({ content: 'Marked solved. Thanks for closing the loop — the next person can find this.' }).catch(() => null)
    return 'Marked solved.'
  }

  async nudgeHelpThreads(): Promise<number> {
    if (!this.config.helpNudgeEnabled) return 0
    const helpId = this.channelId('help')
    if (!helpId) return 0
    const channel = await this.client.channels.fetch(helpId).catch(() => null)
    if (!channel || (channel.type !== ChannelType.GuildForum && channel.type !== ChannelType.GuildText)) return 0
    const active = await channel.threads.fetchActive().catch(() => null)
    if (!active) return 0
    const cutoff = Date.now() - this.config.helpNudgeHours * 3_600_000
    let nudged = 0

    for (const thread of active.threads.values()) {
      if (thread.ownerId === this.client.user?.id) continue
      if (thread.createdTimestamp && thread.createdTimestamp > cutoff) continue
      let record = this.store.helpThread(thread.id)
      if (record?.solved_at || record?.nudged_at) continue
      const parent = thread.parent
      if (parent?.type === ChannelType.GuildForum) {
        const solved = parent.availableTags.find((tag) => tag.name.toLowerCase() === 'solved')
        if (solved && thread.appliedTags.includes(solved.id)) continue
      }
      if ((thread.messageCount ?? 0) > 1) continue
      if (!record) {
        this.store.registerHelpThread({
          threadId: thread.id,
          channelId: thread.parentId ?? helpId,
          authorId: thread.ownerId ?? 'unknown',
          title: thread.name,
          createdAt: thread.createdAt?.toISOString() ?? nowIso(),
        })
        record = this.store.helpThread(thread.id)
      }
      const content =
        record?.author_id && record.author_id !== 'unknown'
          ? `<@${record.author_id}> this help post is still unanswered. If you solved it, run \`/solved\`. If you can help, reply with what you tried.`
          : 'This help post is still unanswered. If you solved it, run `/solved`. If you can help, reply with what you tried.'
      await thread.send({ content, allowedMentions: record?.author_id ? { users: [record.author_id] } : { parse: [] } }).catch(() => null)
      this.store.markHelpNudged(thread.id)
      nudged += 1
    }
    if (nudged > 0) this.log.info(`Nudged ${nudged} unanswered help thread(s)`)
    return nudged
  }

  async setSuggestionStatus(thread: ThreadChannel, status: string, note?: string, guild?: Guild): Promise<void> {
    const suggestionsId = this.channelId('suggestions')
    if (!suggestionsId || thread.parentId !== suggestionsId) throw new Error('Use `/suggestion` inside a suggestion thread.')
    if (!SUGGESTION_STATUSES.has(status)) throw new Error('Unknown suggestion status.')
    this.store.setSuggestionStatus(thread.id, status)
    const parent = thread.parent
    if (parent?.type === ChannelType.GuildForum) {
      const keep = thread.appliedTags.filter(
        (id) => !parent.availableTags.some((tag) => tag.id === id && SUGGESTION_STATUSES.has(tag.name.toLowerCase())),
      )
      const tag = parent.availableTags.find((item) => item.name.toLowerCase() === status)
      if (tag) await thread.setAppliedTags([...keep, tag.id]).catch(() => null)
    }
    const message = note?.trim()
      ? `Status: **${status}**. ${note.trim()}`
      : `Status: **${status}**.`
    await thread.send({ content: message }).catch(() => null)

    if (status === 'shipped' && guild) {
      await this.announceShipped(guild, thread, note).catch((error: unknown) => {
        this.log.warn(`Could not announce shipped suggestion: ${String(error)}`)
      })
    }
  }

  /**
   * Creates a suggestion post from the `/suggest` modal. Forums get a thread
   * tagged `idea`; text-only servers get a thread started from a message, so the
   * status workflow still works.
   */
  async createSuggestion(guild: Guild, authorId: string, draft: SuggestionDraft): Promise<{ threadId: string; url: string }> {
    const suggestionsId = this.channelId('suggestions')
    if (!suggestionsId) throw new Error('This server has no suggestion channel configured.')
    const channel = await this.client.channels.fetch(suggestionsId).catch(() => null)
    if (!channel) throw new Error('The suggestion channel no longer exists. Run `/setup`.')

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
      thread = await message
        .startThread({ name, reason: 'Suggestion from /suggest' })
        .catch(() => null)
    }

    if (!thread) throw new Error('I could not start a suggestion thread here.')

    this.store.createSuggestion({
      threadId: thread.id,
      channelId: suggestionsId,
      authorId,
      title: name,
    })
    this.log.info(`Created suggestion thread ${thread.id} for ${authorId}`)
    return { threadId: thread.id, url: `https://discord.com/channels/${guild.id}/${thread.id}` }
  }

  /**
   * Read suggestion threads for an external integration. The body comes from
   * the thread starter message; the store keeps the workflow state.
   */
  async listSuggestions(sinceIso: string, limit = 50): Promise<SuggestionView[]> {
    const records = this.store
      .suggestionsSince(sinceIso)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, Math.max(1, Math.min(100, limit)))
    const out: SuggestionView[] = []
    for (const record of records) {
      let body = ''
      try {
        const channel = await this.client.channels.fetch(record.thread_id)
        if (channel?.isThread()) {
          const starter = await channel.fetchStarterMessage().catch(() => null)
          const embed = starter?.embeds?.[0]
          body = String(starter?.content || embed?.description || '').trim()
        }
      } catch {
        // The thread may be archived or deleted. Keep the stored workflow row.
      }
      const approval = this.store.suggestionApproval(record.thread_id)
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
  async commentSuggestion(threadId: string, comment: SuggestionComment): Promise<string> {
    const suggestionsId = this.channelId('suggestions')
    if (!suggestionsId) throw new Error('This server has no suggestion channel configured.')
    const channel = await this.client.channels.fetch(threadId).catch(() => null)
    if (!channel || !channel.isThread() || channel.parentId !== suggestionsId) {
      throw new Error('Suggestion thread not found in the suggestions channel.')
    }
    const content = comment.content?.trim() || undefined
    const embeds = comment.embed ? [EmbedBuilder.from(comment.embed)] : []
    if (!content && embeds.length === 0) throw new Error('A comment or embed is required.')
    if (comment.status !== undefined) {
      const status = comment.status.toLowerCase()
      if (!SUGGESTION_STATUSES.has(status)) throw new Error('Unknown suggestion status.')
      this.store.setSuggestionStatus(channel.id, status)
      const parent = channel.parent
      if (parent?.type === ChannelType.GuildForum) {
        const keep = channel.appliedTags.filter(
          (id) => !parent.availableTags.some((tag) => tag.id === id && SUGGESTION_STATUSES.has(tag.name.toLowerCase())),
        )
        const tag = parent.availableTags.find((item) => item.name.toLowerCase() === status)
        if (tag) await channel.setAppliedTags([...keep, tag.id]).catch(() => null)
      }
      if (status === 'shipped') {
        await this.announceShipped(channel.guild, channel, content).catch((error: unknown) => {
          this.log.warn(`Could not announce shipped suggestion: ${String(error)}`)
        })
      }
    }
    await channel.send({ content, embeds, allowedMentions: { parse: [] } })
    return channel.id
  }

  /** Ask the project owner to approve or decline the build in the thread. */
  async requestApproval(
    threadId: string,
    input: { decisionId?: string; summary?: string; rationale?: string; progress?: string; kind?: string },
  ): Promise<ReturnType<Store['suggestionApproval']>> {
    const suggestionsId = this.channelId('suggestions')
    if (!suggestionsId) throw new Error('This server has no suggestion channel configured.')
    const channel = await this.client.channels.fetch(threadId).catch(() => null)
    if (!channel || !channel.isThread() || channel.parentId !== suggestionsId) {
      throw new Error('Suggestion thread not found in the suggestions channel.')
    }
    const record = this.store.requestSuggestionApproval({ threadId: channel.id, ...input })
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
    this.store.setSuggestionApprovalMessage(channel.id, message.id)
    return this.store.suggestionApproval(channel.id)
  }

  /** Record an owner decision and close the approval prompt. */
  async resolveApproval(
    threadId: string,
    status: 'approved' | 'rejected',
    resolvedBy: string,
    note?: string,
  ): Promise<ReturnType<Store['suggestionApproval']>> {
    const suggestionsId = this.channelId('suggestions')
    if (!suggestionsId) throw new Error('This server has no suggestion channel configured.')
    const channel = await this.client.channels.fetch(threadId).catch(() => null)
    if (!channel || !channel.isThread() || channel.parentId !== suggestionsId) {
      throw new Error('Suggestion thread not found in the suggestions channel.')
    }
    const existing = this.store.suggestionApproval(channel.id)
    if (!existing || existing.status === status) return existing
    this.store.resolveSuggestionApproval(channel.id, status, resolvedBy, note)
    const record = this.store.suggestionApproval(channel.id)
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
    const content =
      status === 'approved'
        ? `Approved by ${actor}.`
        : `Declined by ${actor}.${note ? ` ${note}` : ''}`
    await channel.send({ content, allowedMentions: { parse: [] } }).catch(() => null)
    return record
  }

  /** Posts a shipped suggestion to the announcement channel once, with the updates ping when present. */
  async announceShipped(guild: Guild, thread: ThreadChannel, note?: string): Promise<boolean> {
    const announcementsId = this.channelId('announcements')
    if (!announcementsId) return false
    const source = 'suggestion'
    const externalId = `${thread.id}:shipped`
    if (this.store.wasAnnounced(source, externalId)) return false

    const channel = await this.client.channels.fetch(announcementsId).catch(() => null)
    if (!channel || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement)) return false

    const updatesRole = this.store.managed('role', 'updates')
    const url = `https://discord.com/channels/${guild.id}/${thread.id}`
    const embed = new EmbedBuilder()
      .setTitle(truncate(thread.name, 250))
      .setURL(url)
      .setColor(0x2ea44f)
      .setDescription(
        truncate(
          [note?.trim(), `Suggested and tracked in <#${this.channelId('suggestions')}>.`]
            .filter(Boolean)
            .join('\n\n'),
          2000,
        ),
      )
      .setTimestamp(new Date())

    const message = await (channel as TextChannel).send({
      content: updatesRole ? `<@&${updatesRole}>` : undefined,
      embeds: [embed],
      allowedMentions: updatesRole ? { roles: [updatesRole] } : { parse: [] },
    })
    if (channel.type === ChannelType.GuildAnnouncement) {
      await message.crosspost().catch(() => null)
    }
    this.store.recordAnnouncement({
      source,
      externalId,
      kind: 'announcement',
      title: thread.name,
      url,
      channelId: channel.id,
      messageId: message.id,
    })
    this.log.info(`Announced shipped suggestion ${thread.id}`)
    return true
  }

  stats(days = 7): Stats {
    return this.store.stats(days)
  }

  helpSolvedRatio(days = 7): string {
    const stats = this.store.stats(days)
    if (stats.helpPosts === 0) return '0 / 0'
    return `${stats.helpSolved} / ${stats.helpPosts}`
  }
}
