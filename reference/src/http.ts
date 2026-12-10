import { timingSafeEqual } from 'node:crypto'
import type { Client } from 'discord.js'
import type { AnnouncementKind, AnnouncementService } from './announce'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { Store } from './store'

export interface HttpContext {
  config: Config
  loaded: LoadedPreset
  store: Store
  client: Client
  log: Logger
  startedAt: number
  announcements: AnnouncementService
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

const KINDS = new Set<AnnouncementKind>(['announcement', 'release', 'event', 'digest'])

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
          announcements: ctx.store.announcementCount(),
        })
      }

      if (request.method === 'GET' && url.pathname === '/pulse') {
        // Aggregate community activity for the sources digest. No member data.
        if (!ctx.config.announceToken) {
          return json(503, { error: 'pulse is disabled: set ANNOUNCE_TOKEN' })
        }
        if (!authorize(request, ctx.config.announceToken)) {
          return json(401, { error: 'unauthorized' })
        }
        const daysRaw = Number.parseInt(url.searchParams.get('days') ?? '7', 10)
        const days = Number.isInteger(daysRaw) && daysRaw >= 1 && daysRaw <= 30 ? daysRaw : 7
        const stats = ctx.store.stats(days)
        const reports = ctx.store.reportCounts()
        const since = new Date(Date.now() - days * 86_400_000).toISOString()
        return json(200, {
          ok: true,
          windowDays: days,
          joins: stats.joins,
          helpPosts: stats.helpPosts,
          helpSolved: stats.helpSolved,
          suggestions: stats.suggestions,
          suggestionStatuses: ctx.store.suggestionCountsSince(since),
          warnings: stats.warnings,
          openReports: reports.open,
          handledReports: reports.handled,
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
        image?: unknown
        channelKey?: unknown
        kind?: unknown
        thread?: unknown
        roleKey?: unknown
        source?: unknown
        externalId?: unknown
        native?: unknown
      }
      try {
        body = (await request.json()) as typeof body
      } catch {
        return json(400, { error: 'invalid JSON' })
      }

      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
      const channelKey = typeof body.channelKey === 'string' ? body.channelKey : 'announcements'
      const kind = typeof body.kind === 'string' ? body.kind : 'announcement'
      if (!title || title.length > 250) return json(400, { error: 'title must be 1-250 characters' })
      if (summary.length > 2000) return json(400, { error: 'summary must be at most 2000 characters' })
      if (!/^[a-z0-9-]+$/.test(channelKey)) return json(400, { error: 'invalid channelKey' })
      if (!KINDS.has(kind as AnnouncementKind)) return json(400, { error: 'invalid kind' })
      if (body.thread !== undefined && typeof body.thread !== 'boolean') return json(400, { error: 'thread must be boolean' })
      if (body.roleKey !== undefined && (typeof body.roleKey !== 'string' || !/^[a-z0-9-]+$/.test(body.roleKey))) {
        return json(400, { error: 'invalid roleKey' })
      }
      if (body.source !== undefined && typeof body.source !== 'string') return json(400, { error: 'invalid source' })
      if (body.externalId !== undefined && typeof body.externalId !== 'string') {
        return json(400, { error: 'invalid externalId' })
      }
      if (body.native !== undefined && typeof body.native !== 'boolean') {
        return json(400, { error: 'native must be boolean' })
      }

      let link: string | undefined
      for (const [name, value] of [['url', body.url], ['image', body.image]] as const) {
        if (value === undefined) continue
        if (typeof value !== 'string' || !value.trim()) return json(400, { error: `${name} must be a URL` })
        try {
          const parsed = new URL(value.trim())
          if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('unsupported protocol')
          if (name === 'url') link = parsed.toString()
        } catch {
          return json(400, { error: `${name} must be an absolute http(s) URL` })
        }
      }

      const guild = ctx.client.guilds.cache.get(ctx.config.guildId) ?? (await ctx.client.guilds.fetch(ctx.config.guildId).catch(() => null))
      if (!guild) return json(503, { error: 'bot is not connected to the configured guild' })

      try {
        const result = await ctx.announcements.post(guild, {
          title,
          summary,
          url: link,
          image: typeof body.image === 'string' ? body.image.trim() : undefined,
          kind: kind as AnnouncementKind,
          channelKey,
          thread: body.thread === true,
          roleKey: typeof body.roleKey === 'string' ? body.roleKey : undefined,
          source: typeof body.source === 'string' ? body.source : undefined,
          externalId: typeof body.externalId === 'string' ? body.externalId : undefined,
          native: body.native === true,
        })
        return json(result.skipped ? 200 : 201, result)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.log.error(`HTTP announcement failed: ${message}`)
        return json(400, { error: message })
      }
    },
  })

  ctx.log.info(`HTTP API listening on http://${ctx.config.httpHost}:${server.port}`)
  return server
}
