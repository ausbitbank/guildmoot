import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  type Message,
  type ThreadChannel,
} from 'discord.js'
import { nowIso } from '../util/time'
import type { CommunityContext } from './context'
import { addTag, channelId } from './tags'
import { UserError } from '../util/errors'
import { logAction, type ModerationContext } from '../moderation/modlog'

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

export function hasHelperRole(ctx: CommunityContext, roles: readonly string[]): boolean {
  if (roles.length === 0) return false
  const keys = new Set(['helper', 'helpers', 'support'])
  for (const spec of ctx.loaded.preset?.roles ?? []) {
    if (/helper|support/i.test(`${spec.key} ${spec.name}`)) keys.add(spec.key)
  }
  for (const key of keys) {
    const roleId = ctx.store.managed('role', key)
    if (roleId && roles.includes(roleId)) return true
  }
  return false
}

export async function claimHelpThread(ctx: CommunityContext, threadId: string, userId: string): Promise<string> {
  const record = ctx.store.helpThread(threadId)
  if (!record) throw new UserError('Help thread not found.')
  if (record.solved_at) throw new UserError('This help thread is already marked solved.')
  if (record.claimed_by && record.claimed_by !== userId) {
    throw new UserError(`This question was already claimed by <@${record.claimed_by}>.`)
  }
  ctx.store.claimHelpThread(threadId, userId)
  ctx.store.addAudit?.({
    actorId: userId,
    action: 'help.claim',
    targetId: record.author_id,
    detail: { threadId },
  })
  const channel = await ctx.client.channels.fetch(threadId).catch(() => null)
  if (channel?.isThread()) {
    await channel
      .send({ content: `<@${userId}> is taking this question.`, allowedMentions: { users: [userId] } })
      .catch(() => null)
  }
  return `You are marked as the helper for <#${threadId}>.`
}

export async function escalateHelpThreads(ctx: CommunityContext): Promise<number> {
  if (ctx.config.helpEscalateHours <= 0) return 0
  const cutoff = Date.now() - ctx.config.helpEscalateHours * 3_600_000
  const records = ctx.store.helpSince('1970-01-01T00:00:00.000Z')
  let escalated = 0
  for (const record of records) {
    if (record.solved_at || record.escalated_at || record.claimed_by || record.first_response_at) continue
    const created = Date.parse(record.created_at)
    if (!Number.isFinite(created) || created > cutoff) continue
    const guild =
      ctx.client.guilds?.cache.get(record.guild_id) ??
      (await ctx.client.guilds?.fetch(record.guild_id).catch(() => null)) ??
      null
    if (!guild) continue
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`gw:help:claim:${record.thread_id}`)
        .setLabel("I'll take this")
        .setStyle(ButtonStyle.Primary),
    )
    const embed = new EmbedBuilder()
      .setTitle('Help thread needs attention')
      .setDescription(
        `<#${record.thread_id}> has had no claim or reply for over ${ctx.config.helpEscalateHours} hours.`,
      )
      .addFields(
        { name: 'Thread', value: `<#${record.thread_id}>`, inline: true },
        { name: 'Opened', value: record.created_at.slice(0, 10), inline: true },
        {
          name: 'Author',
          value: record.author_id && record.author_id !== 'unknown' ? `<@${record.author_id}>` : 'unknown',
          inline: true,
        },
      )
      .setColor(0xd29922)
    await logAction(ctx as unknown as ModerationContext, guild, embed, {
      actorId: 'system',
      action: 'help.escalate',
      targetId: record.author_id,
      detail: { threadId: record.thread_id },
      components: [row],
    })
    ctx.store.escalateHelpThread(record.thread_id)
    escalated += 1
  }
  if (escalated > 0) ctx.log.info(`Escalated ${escalated} unanswered help thread(s)`)
  return escalated
}

export async function recordHelpFirstResponseFromMessage(
  ctx: CommunityContext,
  message: Pick<Message, 'author' | 'channelId'>,
): Promise<boolean> {
  const record = ctx.store.helpThread(message.channelId)
  if (!record || !message.author || message.author.id === record.author_id) return false
  const helpId = channelId(ctx, 'help')
  if (helpId && record.channel_id !== helpId) return false
  if (record.first_response_at) return false
  ctx.store.recordHelpFirstResponse(record.thread_id)
  return true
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
