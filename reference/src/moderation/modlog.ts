import {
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

export async function logAction(ctx: ModerationContext, guild: Guild, embed: EmbedBuilder): Promise<void> {
  const channel = await modlogChannel(ctx, guild)
  if (channel) await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => null)
}
