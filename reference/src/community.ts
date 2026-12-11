import type { Client, Guild, ThreadChannel } from 'discord.js'
import { AnnouncementService } from './announce'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { Stats, Store } from './store'
import { nowIso } from './util/time'
import type { CommunityContext } from './community/context'
import { markHelpSolved as markSolved, nudgeHelpThreads as nudgeThreads } from './community/help'
import { SUGGESTION_STATUSES } from './community/statuses'
import {
  announceShipped as announceShippedSuggestion,
  commentSuggestion as commentOnSuggestion,
  createSuggestion as createSuggestionThread,
  listSuggestions as listSuggestionThreads,
  requestApproval as requestSuggestionApproval,
  resolveApproval as resolveSuggestionApproval,
  setSuggestionStatus as setStatus,
  type SuggestionComment,
  type SuggestionDraft,
  type SuggestionView,
} from './community/suggestions'
import { addTag, channelId } from './community/tags'

export type { SuggestionComment, SuggestionDraft, SuggestionView }
export { SUGGESTION_STATUSES }

/**
 * Community facade. Help threads and suggestions live in community/ so each
 * workflow can be read and tested without the other.
 */
export class CommunityService {
  private readonly ctx: CommunityContext

  constructor(
    client: Client,
    config: Config,
    loaded: LoadedPreset,
    store: Store,
    log: Logger,
    announcements?: AnnouncementService,
  ) {
    this.ctx = {
      client,
      config,
      loaded,
      store,
      log,
      announcements: announcements ?? new AnnouncementService(client, store, log),
    }
  }

  async onThreadCreate(thread: ThreadChannel): Promise<void> {
    if (thread.ownerId === this.ctx.client.user?.id) return
    const helpId = channelId(this.ctx, 'help')
    const suggestionsId = channelId(this.ctx, 'suggestions')
    const authorId = thread.ownerId ?? 'unknown'
    const createdAt = thread.createdAt?.toISOString() ?? nowIso()

    if (helpId && thread.parentId === helpId) {
      this.ctx.store.registerHelpThread({
        threadId: thread.id,
        channelId: helpId,
        authorId,
        title: thread.name,
        createdAt,
      })
      await addTag(thread, 'question')
      this.ctx.log.info(`Registered help thread ${thread.id}`)
    }

    if (suggestionsId && thread.parentId === suggestionsId) {
      this.ctx.store.createSuggestion({ threadId: thread.id, channelId: suggestionsId, authorId, title: thread.name })
      await addTag(thread, 'idea')
      this.ctx.log.info(`Registered suggestion thread ${thread.id}`)
    }
  }

  markHelpSolved(thread: ThreadChannel, userId: string, canModerate: boolean): Promise<string> {
    return markSolved(this.ctx, thread, userId, canModerate)
  }

  nudgeHelpThreads(): Promise<number> {
    return nudgeThreads(this.ctx)
  }

  setSuggestionStatus(thread: ThreadChannel, status: string, note?: string, guild?: Guild): Promise<void> {
    return setStatus(this.ctx, thread, status, note, guild)
  }

  createSuggestion(guild: Guild, authorId: string, draft: SuggestionDraft): Promise<{ threadId: string; url: string }> {
    return createSuggestionThread(this.ctx, guild, authorId, draft)
  }

  listSuggestions(sinceIso: string, limit = 50): Promise<SuggestionView[]> {
    return listSuggestionThreads(this.ctx, sinceIso, limit)
  }

  commentSuggestion(threadId: string, comment: SuggestionComment): Promise<string> {
    return commentOnSuggestion(this.ctx, threadId, comment)
  }

  requestApproval(
    threadId: string,
    input: { decisionId?: string; summary?: string; rationale?: string; progress?: string; kind?: string },
  ): Promise<ReturnType<Store['suggestionApproval']>> {
    return requestSuggestionApproval(this.ctx, threadId, input)
  }

  resolveApproval(
    threadId: string,
    status: 'approved' | 'rejected',
    resolvedBy: string,
    note?: string,
  ): Promise<ReturnType<Store['suggestionApproval']>> {
    return resolveSuggestionApproval(this.ctx, threadId, status, resolvedBy, note)
  }

  announceShipped(guild: Guild, thread: ThreadChannel, note?: string): Promise<boolean> {
    return announceShippedSuggestion(this.ctx, guild, thread, note)
  }

  stats(days = 7): Stats {
    return this.ctx.store.stats(days)
  }
}
