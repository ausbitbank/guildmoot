import { ChannelType, type ThreadChannel } from 'discord.js'
import { nowIso } from '../util/time'
import type { CommunityContext } from './context'
import { addTag, channelId } from './tags'
import { UserError } from '../util/errors'

export async function markHelpSolved(
  ctx: CommunityContext,
  thread: ThreadChannel,
  userId: string,
  canModerate: boolean,
): Promise<string> {
  const helpId = channelId(ctx, 'help')
  if (!helpId || thread.parentId !== helpId) throw new UserError('Use `/solved` inside a help thread.')
  const record = ctx.store.helpThread(thread.id)
  if (!record) {
    ctx.store.registerHelpThread({
      threadId: thread.id,
      channelId: helpId,
      authorId: thread.ownerId ?? 'unknown',
      title: thread.name,
      createdAt: thread.createdAt?.toISOString() ?? nowIso(),
    })
  }
  if (!canModerate && thread.ownerId !== userId) {
    throw new UserError('Only the person who opened the thread or a moderator can mark it solved.')
  }
  ctx.store.markHelpSolved(thread.id)
  await addTag(thread, 'solved')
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
  await thread
    .send({ content: 'Marked solved. Thanks for closing the loop — the next person can find this.' })
    .catch(() => null)
  return 'Marked solved.'
}

export async function nudgeHelpThreads(ctx: CommunityContext): Promise<number> {
  if (!ctx.config.helpNudgeEnabled) return 0
  const helpId = channelId(ctx, 'help')
  if (!helpId) return 0
  const channel = await ctx.client.channels.fetch(helpId).catch(() => null)
  if (!channel || (channel.type !== ChannelType.GuildForum && channel.type !== ChannelType.GuildText)) return 0
  const active = await channel.threads.fetchActive().catch(() => null)
  if (!active) return 0
  const cutoff = Date.now() - ctx.config.helpNudgeHours * 3_600_000
  let nudged = 0

  for (const thread of active.threads.values()) {
    if (thread.ownerId === ctx.client.user?.id) continue
    if (thread.createdTimestamp && thread.createdTimestamp > cutoff) continue
    let record = ctx.store.helpThread(thread.id)
    if (record?.solved_at || record?.nudged_at) continue
    const parent = thread.parent
    if (parent?.type === ChannelType.GuildForum) {
      const solved = parent.availableTags.find((tag) => tag.name.toLowerCase() === 'solved')
      if (solved && thread.appliedTags.includes(solved.id)) continue
    }
    if ((thread.messageCount ?? 0) > 1) continue
    if (!record) {
      ctx.store.registerHelpThread({
        threadId: thread.id,
        channelId: thread.parentId ?? helpId,
        authorId: thread.ownerId ?? 'unknown',
        title: thread.name,
        createdAt: thread.createdAt?.toISOString() ?? nowIso(),
      })
      record = ctx.store.helpThread(thread.id)
    }
    const content =
      record?.author_id && record.author_id !== 'unknown'
        ? `<@${record.author_id}> this help post is still unanswered. If you solved it, run \`/solved\`. If you can help, reply with what you tried.`
        : 'This help post is still unanswered. If you solved it, run `/solved`. If you can help, reply with what you tried.'
    await thread
      .send({ content, allowedMentions: record?.author_id ? { users: [record.author_id] } : { parse: [] } })
      .catch(() => null)
    ctx.store.markHelpNudged(thread.id)
    nudged += 1
  }
  if (nudged > 0) ctx.log.info(`Nudged ${nudged} unanswered help thread(s)`)
  return nudged
}
