import { ChannelType, type Client, type ThreadChannel } from 'discord.js'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { Stats, Store } from './store'
import { nowIso } from './util/time'

const SUGGESTION_STATUSES = new Set(['idea', 'planned', 'shipped', 'declined'])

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

  async setSuggestionStatus(thread: ThreadChannel, status: string, note?: string): Promise<void> {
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
