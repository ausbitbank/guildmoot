import {
  type ActionRowBuilder,
  type ButtonBuilder,
  ChannelType,
  EmbedBuilder,
  type Guild,
  type NewsChannel,
  type TextChannel,
  type ThreadChannel,
} from 'discord.js'
import type { Config } from '../config'
import type { Logger } from '../logger'
import type { LoadedPreset } from '../preset'
import type { Store } from '../store'

export interface ModerationContext {
  config: Config
  loaded: LoadedPreset
  store: Store
  log: Logger
}

export type WritableChannel = TextChannel | NewsChannel | ThreadChannel

export function isWritable(channel: unknown): channel is WritableChannel {
  const type = (channel as { type?: ChannelType } | null)?.type
  return type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement || type === ChannelType.PublicThread
}

export async function channelByKey(ctx: ModerationContext, guild: Guild, key: string) {
  const id = ctx.store.managed('channel', key)
  if (!id) return null
  return guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null)) ?? null
}

export async function modlogChannel(ctx: ModerationContext, guild: Guild) {
  const key = ctx.loaded.preset.automod.modlogChannel
  if (!key) return null
  const channel = await channelByKey(ctx, guild, key)
  return isWritable(channel) ? channel : null
}

export interface AuditMeta {
  actorId?: string
  action?: string
  targetId?: string | null
  detail?: unknown
  components?: ActionRowBuilder<ButtonBuilder>[]
}

export function recordAudit(
  ctx: { store: Store },
  input: {
    actorId: string
    action: string
    targetId?: string | null
    detail?: unknown
    discordMessageId?: string | null
  },
): number {
  return ctx.store.addAudit(input)
}

function auditAction(title: string | undefined): string {
  return (
    (title ?? 'moderation')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'moderation'
  )
}

/**
 * Record the audit row first, then make a best-effort staff-channel post.
 * A Discord failure keeps the audit row and logs a warning.
 */
export async function logAction(
  ctx: ModerationContext,
  guild: Guild,
  embed: EmbedBuilder,
  meta?: AuditMeta,
): Promise<string | null> {
  const title = embed.toJSON().title
  const auditId = recordAudit(ctx, {
    actorId: meta?.actorId ?? 'system',
    action: meta?.action ?? auditAction(title),
    targetId: meta?.targetId ?? null,
    detail: meta?.detail ?? (title ? { title } : undefined),
  })
  const channel = await modlogChannel(ctx, guild)
  if (!channel) return null
  try {
    const message = await channel.send({
      embeds: [embed],
      components: meta?.components,
      allowedMentions: { parse: [] },
    })
    ctx.store.setAuditMessage(auditId, message.id)
    return message.id
  } catch (error) {
    ctx.log.warn(`Could not post moderation action to the staff log (audit row #${auditId} kept)`, error)
    return null
  }
}
