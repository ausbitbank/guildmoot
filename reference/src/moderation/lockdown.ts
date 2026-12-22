import { ChannelType, EmbedBuilder, type Guild } from 'discord.js'
import type { LoadedPreset } from '../preset'
import { channelByKey, logAction, recordAudit, type ModerationContext, type WritableChannel } from './modlog'
import { UserError } from '../util/errors'

export type LockdownScope = 'community' | 'support' | 'all'

export function lockdownChannelKeys(loaded: LoadedPreset, scope: LockdownScope): string[] {
  const channels = [...loaded.channels.values()].filter((channel) => channel.access === 'open')
  if (scope === 'all') return channels.map((channel) => channel.key)

  const category = scope === 'community' ? 'community' : 'support'
  const selected = channels.filter((channel) => channel.category === category)
  if (selected.length > 0) return selected.map((channel) => channel.key)

  // A preset may not use the default category keys. Fall back to all open
  // channels rather than silently doing nothing during a raid.
  return channels.map((channel) => channel.key)
}

async function setLockdown(
  ctx: ModerationContext,
  guild: Guild,
  scope: LockdownScope,
  enabled: boolean,
  reason: string,
): Promise<string[]> {
  const changed: string[] = []
  for (const key of lockdownChannelKeys(ctx.loaded, scope)) {
    const channel = await channelByKey(ctx, guild, key)
    if (!channel || !('permissionOverwrites' in channel)) continue
    const voice = channel.type === ChannelType.GuildVoice
    await channel.permissionOverwrites
      .edit(
        guild.roles.everyone,
        voice
          ? { Connect: enabled, Speak: enabled, Stream: enabled }
          : {
              SendMessages: enabled,
              SendMessagesInThreads: enabled,
              CreatePublicThreads: enabled,
            },
        { reason: enabled ? 'Lockdown lifted' : `Lockdown: ${reason}` },
      )
      .catch(() => null)
    changed.push(channel.name)
  }
  return changed
}

export async function lockdownGuild(
  ctx: ModerationContext,
  guild: Guild,
  scope: LockdownScope,
  reason: string,
  actorId = 'system',
): Promise<string[]> {
  const changed = await setLockdown(ctx, guild, scope, false, reason)
  ctx.store.set('moderation.lockdown', JSON.stringify({ scope, reason, changed, at: new Date().toISOString() }))
  ctx.log.warn(`Lockdown (${scope}): ${changed.join(', ')}`)
  await logAction(
    ctx,
    guild,
    new EmbedBuilder()
      .setTitle('Lockdown enabled')
      .setDescription(changed.length > 0 ? changed.map((name) => `#${name}`).join(', ') : 'No channels matched.')
      .addFields({ name: 'Scope', value: scope, inline: true }, { name: 'Reason', value: reason || 'Not given' })
      .setColor(0xcf222e),
    { actorId, action: 'lockdown.enable', detail: { scope, channels: changed.length } },
  )
  return changed
}

export async function unlockGuild(
  ctx: ModerationContext,
  guild: Guild,
  scope: LockdownScope,
  actorId = 'system',
): Promise<string[]> {
  const changed = await setLockdown(ctx, guild, scope, true, 'Lockdown lifted')
  ctx.store.delete('moderation.lockdown')
  ctx.log.info(`Unlocked (${scope}): ${changed.join(', ')}`)
  await logAction(
    ctx,
    guild,
    new EmbedBuilder()
      .setTitle('Lockdown lifted')
      .setDescription(changed.length > 0 ? changed.map((name) => `#${name}`).join(', ') : 'No channels matched.')
      .addFields({ name: 'Scope', value: scope, inline: true })
      .setColor(0x2ea44f),
    { actorId, action: 'lockdown.lift', detail: { scope, channels: changed.length } },
  )
  return changed
}

export async function purgeChannel(
  ctx: ModerationContext,
  channel: WritableChannel,
  count: number,
  targetId?: string,
  actorId = 'system',
): Promise<number> {
  const messages = await channel.messages.fetch({ limit: count })
  const deletable = messages.filter((message) => !message.pinned && (!targetId || message.author.id === targetId))
  const deletedCount =
    deletable.size === 0
      ? 0
      : deletable.size === 1
        ? (await deletable.first()?.delete(), 1)
        : (await channel.bulkDelete(deletable, true)).size
  recordAudit(ctx, {
    actorId,
    action: 'purge',
    targetId: targetId ?? null,
    detail: { channelId: channel.id, scanned: count, deleted: deletedCount, targetOnly: Boolean(targetId) },
  })
  return deletedCount
}

export async function setSlowmode(
  ctx: ModerationContext,
  channel: WritableChannel,
  seconds: number,
  actorId = 'system',
): Promise<void> {
  if (typeof channel.setRateLimitPerUser !== 'function')
    throw new UserError('Slowmode is not available in this channel.')
  await channel.setRateLimitPerUser(seconds, 'Moderation action')
  recordAudit(ctx, {
    actorId,
    action: seconds === 0 ? 'slowmode.disable' : 'slowmode.set',
    detail: { channelId: channel.id, seconds },
  })
}
