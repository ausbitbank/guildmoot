import { timingSafeEqual } from 'node:crypto'
import { ChannelType, EmbedBuilder, type Client, type NewsChannel, type TextChannel } from 'discord.js'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { Store } from './store'
import { truncate } from './util/text'

export interface HttpContext {
  config: Config
  loaded: LoadedPreset
  store: Store
  client: Client
  log: Logger
  startedAt: number
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function authorize(request: Request, token: string | undefined): boolean {
  if (!token) return false
  const header = request.headers.get('authorization') ?? ''
  const [scheme, value] = header.split(' ')
  return scheme?.toLowerCase() === 'bearer' && Boolean(value) && safeEqual(value!, token)
}

export function startHttp(ctx: HttpContext) {
  const server = Bun.serve({
    hostname: ctx.config.httpHost,
    port: ctx.config.httpPort,
    async fetch(request) {
      const url = new URL(request.url)

      if (request.method === 'GET' && url.pathname === '/health') {
        return json(200, {
          ok: true,
          preset: ctx.loaded.preset.id,
          uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
          channels: ctx.store.managedIds('channel').size,
          roles: ctx.store.managedIds('role').size,
        })
      }

      if (request.method !== 'POST' || url.pathname !== '/announce') {
        return json(404, { error: 'not found' })
      }

      if (!ctx.config.announceToken) {
        return json(503, { error: 'announcing is disabled: set ANNOUNCE_TOKEN' })
      }
      if (!authorize(request, ctx.config.announceToken)) {
        return json(401, { error: 'unauthorized' })
      }

      const length = Number.parseInt(request.headers.get('content-length') ?? '0', 10)
      if (Number.isFinite(length) && length > 64_000) return json(413, { error: 'body too large' })

      let body: {
        title?: unknown
        summary?: unknown
        url?: unknown
        channelKey?: unknown
      }
      try {
        body = (await request.json()) as typeof body
      } catch {
        return json(400, { error: 'invalid JSON' })
      }

      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
      const channelKey = typeof body.channelKey === 'string' ? body.channelKey : 'announcements'
      if (!title || title.length > 250) return json(400, { error: 'title must be 1-250 characters' })
      if (!summary || summary.length > 2000) return json(400, { error: 'summary must be 1-2000 characters' })
      if (!/^[a-z0-9-]+$/.test(channelKey)) return json(400, { error: 'invalid channelKey' })

      let link: string | undefined
      if (typeof body.url === 'string' && body.url.trim()) {
        try {
          link = new URL(body.url.trim()).toString()
        } catch {
          return json(400, { error: 'url must be absolute' })
        }
      }

      const channelId = ctx.store.managed('channel', channelKey)
      if (!channelId) return json(404, { error: `unknown channel key "${channelKey}"` })
      const channel = await ctx.client.channels.fetch(channelId).catch(() => null)
      if (!channel || (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement)) {
        return json(409, { error: 'channel is not text or announcement' })
      }

      const embed = new EmbedBuilder()
        .setTitle(truncate(title, 250))
        .setDescription(truncate(summary, 2000))
        .setColor(0x2f81f7)
        .setTimestamp(new Date())
      if (link) embed.setURL(link)
      embed.setFooter({ text: ctx.loaded.preset.name })

      const message = await (channel as TextChannel | NewsChannel).send({
        embeds: [embed],
        allowedMentions: { parse: [] },
      })
      if (channel.type === ChannelType.GuildAnnouncement) await message.crosspost().catch(() => null)

      ctx.log.info(`HTTP announcement posted to #${channel.name}`)
      return json(200, {
        id: message.id,
        channelId: channel.id,
        url: `https://discord.com/channels/${ctx.config.guildId}/${channel.id}/${message.id}`,
      })
    },
  })

  ctx.log.info(`HTTP API listening on http://${ctx.config.httpHost}:${server.port}`)
  return server
}
