import {
  ChannelType,
  type ForumChannel,
  type Guild,
  type GuildBasedChannel,
  type NewsChannel,
  type TextChannel,
} from 'discord.js'

export function isText(channel: GuildBasedChannel | null | undefined): channel is TextChannel | NewsChannel {
  return Boolean(channel && (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement))
}

export function isForum(channel: GuildBasedChannel | null | undefined): channel is ForumChannel {
  return Boolean(channel && channel.type === ChannelType.GuildForum)
}

export async function fetchChannel(guild: Guild, id: string): Promise<GuildBasedChannel | null> {
  return guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null))
}
