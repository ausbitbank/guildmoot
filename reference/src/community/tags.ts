import { ChannelType, type ThreadChannel } from 'discord.js'
import type { CommunityContext } from './context'
import { SUGGESTION_STATUSES } from './statuses'

export function channelId(ctx: CommunityContext, key: string): string | undefined {
  return ctx.store.managed('channel', key)
}

export async function addTag(thread: ThreadChannel, name: string): Promise<void> {
  const parent = thread.parent
  if (!parent || parent.type !== ChannelType.GuildForum) return
  const tag = parent.availableTags.find((item) => item.name.toLowerCase() === name.toLowerCase())
  if (!tag || thread.appliedTags.includes(tag.id)) return
  await thread.setAppliedTags([...thread.appliedTags, tag.id]).catch(() => null)
}

/** Keep exactly one suggestion-status tag on a forum thread. */
export async function applyStatusTag(thread: ThreadChannel, status: string): Promise<void> {
  const parent = thread.parent
  if (parent?.type !== ChannelType.GuildForum) return
  const keep = thread.appliedTags.filter(
    (id) => !parent.availableTags.some((tag) => tag.id === id && SUGGESTION_STATUSES.has(tag.name.toLowerCase())),
  )
  const tag = parent.availableTags.find((item) => item.name.toLowerCase() === status)
  if (tag) await thread.setAppliedTags([...keep, tag.id]).catch(() => null)
}
