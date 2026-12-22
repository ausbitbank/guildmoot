import { ChannelType, EmbedBuilder, type Client, type Guild, type NewsChannel, type TextChannel } from 'discord.js'
import type { Logger } from './logger'
import { recordAudit } from './moderation/modlog'
import type { Store } from './store'
import { UserError } from './util/errors'
import { truncate } from './util/text'

export type AnnouncementKind = 'announcement' | 'release' | 'event' | 'digest'

export interface AnnouncementInput {
  title: string
  summary: string
  url?: string
  image?: string
  kind?: AnnouncementKind
  channelKey?: string
  thread?: boolean
  roleKey?: string
  source?: string
  externalId?: string
  /** Audit actor; defaults to the system identity for scheduled posts. */
  actorId?: string
  /** Let Discord build a native link preview instead of a custom embed. */
  native?: boolean
}

export interface AnnouncementResult {
  skipped: boolean
  channelId?: string
  messageId?: string
  threadId?: string
  url?: string
}

export function kindColor(kind: AnnouncementKind | undefined): number {
  switch (kind) {
    case 'release':
      return 0x2ea44f
    case 'event':
      return 0xd29922
    case 'digest':
      return 0x6f42c1
    default:
      return 0x2f81f7
  }
}

export function nativeAnnouncementContent(url: string, roleId?: string): string {
  return [roleId ? `<@&${roleId}>` : '', url].filter(Boolean).join('\n')
}

export function announcementEmbed(input: AnnouncementInput): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(truncate(input.title, 250))
    .setColor(kindColor(input.kind))
    .setTimestamp(new Date())
  const summary = input.summary.trim()
  if (summary && summary.toLowerCase() !== input.title.trim().toLowerCase()) {
    embed.setDescription(truncate(summary, 2000))
  }
  if (input.url) embed.setURL(input.url)
  if (input.image) embed.setImage(input.image)
  return embed
}

export class AnnouncementService {
  constructor(
    private readonly client: Client,
    private readonly store: Store,
    private readonly log: Logger,
  ) {}

  async post(guild: Guild, input: AnnouncementInput): Promise<AnnouncementResult> {
    if (input.source && input.externalId && this.store.wasAnnounced(input.source, input.externalId)) {
      this.log.debug(`Skipping already-announced ${input.source}/${input.externalId}`)
      return { skipped: true }
    }

    const channelKey = input.channelKey ?? 'announcements'
    const channelId = this.store.managed('channel', channelKey)
    if (!channelId) throw new UserError(`Unknown channel key "${channelKey}". Run /setup first.`)
    const channel = await this.client.channels.fetch(channelId).catch(() => null)
    if (!channel || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement)) {
      throw new UserError(`Channel "${channelKey}" is not a text or announcement channel.`)
    }

    const roleId = input.roleKey ? this.store.managed('role', input.roleKey) : undefined
    const allowedMentions = roleId ? { roles: [roleId] } : { parse: [] }
    const url = input.url
    const native = input.native === true && Boolean(url)
    const message = native
      ? await (channel as TextChannel | NewsChannel).send({
          content: nativeAnnouncementContent(url ?? '', roleId),
          allowedMentions,
        })
      : await (channel as TextChannel | NewsChannel).send({
          content: roleId ? `<@&${roleId}>` : undefined,
          embeds: [announcementEmbed(input)],
          allowedMentions,
        })

    if (channel.type === ChannelType.GuildAnnouncement) {
      await message.crosspost().catch((error: unknown) => this.log.warn('Could not crosspost announcement', error))
    }

    let threadId: string | undefined
    if (input.thread && channel.type === ChannelType.GuildText && 'startThread' in message) {
      const thread = await message
        .startThread({ name: truncate(input.title, 90), autoArchiveDuration: 10_080 })
        .catch((error: unknown) => {
          this.log.warn('Could not start announcement thread', error)
          return null
        })
      threadId = thread?.id
      if (thread) {
        await thread
          .send({ content: 'Discuss this update here. Keep support questions in the help channel.' })
          .catch(() => null)
      }
    }

    this.store.recordAnnouncement({
      source: input.source,
      externalId: input.externalId,
      kind: input.kind ?? 'announcement',
      title: input.title,
      url: input.url,
      channelId: channel.id,
      messageId: message.id,
    })
    recordAudit(
      { store: this.store },
      {
        actorId: input.actorId ?? 'system',
        action: 'announce.post',
        targetId: channel.id,
        detail: {
          title: input.title,
          kind: input.kind ?? 'announcement',
          channelKey,
          source: input.source ?? null,
          externalId: input.externalId ?? null,
          threadId: threadId ?? null,
        },
        discordMessageId: message.id,
      },
    )
    this.log.info(`Announced "${input.title}" in #${channel.name}`)

    return {
      skipped: false,
      channelId: channel.id,
      messageId: message.id,
      threadId,
      url: `https://discord.com/channels/${guild.id}/${channel.id}/${message.id}`,
    }
  }
}
