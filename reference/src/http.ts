import { randomUUID, timingSafeEqual } from 'node:crypto'
import type { APIEmbed, Client } from 'discord.js'
import type { AnnouncementKind, AnnouncementService } from './announce'
import type { CommunityService } from './community'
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
  community: CommunityService
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function requestIdFor(request: Request): string {
  const incoming = request.headers.get('x-request-id')
  return incoming && /^[A-Za-z0-9._-]{1,64}$/.test(incoming) ? incoming : randomUUID()
}

function withRequestId(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers)
  headers.set('x-request-id', requestId)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function logRequest(log: Logger, requestId: string, request: Request, started: number, status: number): void {
  const fields = {
    requestId,
    method: request.method,
    path: new URL(request.url).pathname,
    status,
    durationMs: Date.now() - started,
  }
  if (status >= 500) log.error('http.request', fields)
  else if (status >= 400) log.warn('http.request', fields)
  else log.debug('http.request', fields)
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

/** Shared gate for every announce-token route. The disabled message names the feature. */
function requireToken(request: Request, token: string | undefined, label: string): Response | undefined {
  if (!token) return json(503, { error: `${label} is disabled: set ANNOUNCE_TOKEN` })
  if (!authorize(request, token)) return json(401, { error: 'unauthorized' })
  return undefined
}

type JsonBody = { ok: true; body: Record<string, unknown> } | { ok: false; response: Response }

async function readJson(request: Request, limit = 64_000): Promise<JsonBody> {
  const length = Number.parseInt(request.headers.get('content-length') ?? '0', 10)
  if (Number.isFinite(length) && length > limit) return { ok: false, response: json(413, { error: 'body too large' }) }
  try {
    return { ok: true, body: (await request.json()) as Record<string, unknown> }
  } catch {
    return { ok: false, response: json(400, { error: 'invalid JSON' }) }
  }
}

function optionalString(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`${name} must be a string`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw new Error(`${name} must be at most ${max} characters`)
  return trimmed || undefined
}

/** Validate a small, safe subset of Discord's embed shape for external callers. */
export function parseEmbed(value: unknown): APIEmbed {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('embed must be an object')
  const input = value as Record<string, unknown>
  const embed: APIEmbed = {}
  const title = optionalString(input.title, 'embed.title', 256)
  const description = optionalString(input.description, 'embed.description', 4096)
  if (title) embed.title = title
  if (description) embed.description = description
  if (input.color !== undefined) {
    if (!Number.isInteger(input.color) || (input.color as number) < 0 || (input.color as number) > 0xffffff) {
      throw new Error('embed.color must be an integer between 0 and 16777215')
    }
    embed.color = input.color as number
  }
  if (input.fields !== undefined) {
    if (!Array.isArray(input.fields) || input.fields.length > 10)
      throw new Error('embed.fields must be an array of at most 10 fields')
    embed.fields = input.fields.map((field, index) => {
      if (!field || typeof field !== 'object' || Array.isArray(field))
        throw new Error(`embed.fields[${index}] must be an object`)
      const item = field as Record<string, unknown>
      const name = optionalString(item.name, `embed.fields[${index}].name`, 256)
      const value = optionalString(item.value, `embed.fields[${index}].value`, 1024)
      if (!name || !value) throw new Error(`embed.fields[${index}] needs a name and value`)
      if (item.inline !== undefined && typeof item.inline !== 'boolean')
        throw new Error(`embed.fields[${index}].inline must be boolean`)
      return { name, value, inline: item.inline === true }
    })
  }
  if (input.footer !== undefined) {
    if (!input.footer || typeof input.footer !== 'object' || Array.isArray(input.footer))
      throw new Error('embed.footer must be an object')
    const text = optionalString((input.footer as Record<string, unknown>).text, 'embed.footer.text', 2048)
    if (text) embed.footer = { text }
  }
  if (input.timestamp !== undefined) {
    if (typeof input.timestamp !== 'string' || Number.isNaN(Date.parse(input.timestamp))) {
      throw new Error('embed.timestamp must be an ISO date')
    }
    embed.timestamp = input.timestamp
  }
  if (!embed.title && !embed.description && !embed.fields?.length) {
    throw new Error('embed needs a title, description or fields')
  }
  return embed
}

export function startHttp(ctx: HttpContext) {
  const route = async (request: Request): Promise<Response> => {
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
      const denied = requireToken(request, ctx.config.announceToken, 'pulse')
      if (denied) return denied
      const daysRaw = Number.parseInt(url.searchParams.get('days') ?? '7', 10)
      const days = Number.isInteger(daysRaw) && daysRaw >= 1 && daysRaw <= 30 ? daysRaw : 7
      const stats = ctx.store.stats(days)
      const reports = ctx.store.reportCounts()
      const reportMetrics = ctx.store.reportMetrics()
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
        unclaimedReports: reportMetrics.unclaimed,
        oldestReportAgeHours: stats.oldestReportAgeHours,
        reportFirstResponseSeconds: stats.reportFirstResponseSeconds,
        handledReports: reports.handled,
        helpFirstResponseSeconds: stats.helpFirstResponseSeconds,
        helpFirstResponses: stats.helpFirstResponses,
        staleSuggestions: stats.staleSuggestions,
      })
    }

    if (request.method === 'GET' && url.pathname === '/audit') {
      const denied = requireToken(request, ctx.config.announceToken, 'audit')
      if (denied) return denied
      const sinceRaw = url.searchParams.get('since')
      let since = new Date(Date.now() - 7 * 86_400_000).toISOString()
      if (sinceRaw) {
        const parsed = Date.parse(sinceRaw)
        if (!Number.isFinite(parsed)) return json(400, { error: 'since must be an ISO date' })
        since = new Date(parsed).toISOString()
      }
      const actionRaw = url.searchParams.get('action')
      const action = actionRaw && /^[a-z0-9_.:-]{1,100}$/i.test(actionRaw) ? actionRaw : undefined
      if (actionRaw && !action) return json(400, { error: 'invalid action filter' })
      const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '50', 10)
      const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 200 ? limitRaw : 50
      const entries = ctx.store.auditSince(since, { action, limit })
      return json(200, { ok: true, guildId: ctx.config.guildId, since, entries })
    }

    if (request.method === 'GET' && url.pathname === '/suggestions') {
      const denied = requireToken(request, ctx.config.announceToken, 'suggestions')
      if (denied) return denied
      const daysRaw = Number.parseInt(url.searchParams.get('days') ?? '30', 10)
      const days = Number.isInteger(daysRaw) && daysRaw >= 1 && daysRaw <= 90 ? daysRaw : 30
      const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '50', 10)
      const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 100 ? limitRaw : 50
      const since = new Date(Date.now() - days * 86_400_000).toISOString()
      try {
        const suggestions = await ctx.community.listSuggestions(since, limit)
        return json(200, { ok: true, guildId: ctx.config.guildId, suggestions })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.log.error(`HTTP suggestions read failed: ${message}`)
        return json(500, { error: message })
      }
    }

    const suggestionComment = url.pathname.match(/^\/suggestions\/(\d{15,22})\/comment$/)
    if (request.method === 'POST' && suggestionComment) {
      const denied = requireToken(request, ctx.config.announceToken, 'suggestions')
      if (denied) return denied
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      const body = parsed.body
      const content = typeof body.content === 'string' ? body.content.trim() : ''
      if (content.length > 2000) return json(400, { error: 'content must be at most 2000 characters' })
      const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : undefined
      if (status && !['idea', 'planned', 'shipped', 'declined'].includes(status)) {
        return json(400, { error: 'status must be idea, planned, shipped or declined' })
      }
      let embed: APIEmbed | undefined
      try {
        embed = body.embed === undefined ? undefined : parseEmbed(body.embed)
      } catch (error) {
        return json(400, { error: error instanceof Error ? error.message : String(error) })
      }
      if (!content && !embed) return json(400, { error: 'content or embed is required' })
      try {
        await ctx.community.commentSuggestion(
          suggestionComment[1],
          { content: content || undefined, embed, status },
          'dashboard',
        )
        ctx.store.addAudit({
          actorId: 'dashboard',
          action: 'suggestion.http_comment',
          targetId: ctx.store.suggestion(suggestionComment[1])?.author_id ?? suggestionComment[1],
          detail: { threadId: suggestionComment[1], status: status ?? null, hasEmbed: Boolean(embed) },
        })
        return json(200, { ok: true, threadId: suggestionComment[1] })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.log.error(`HTTP suggestion comment failed: ${message}`)
        return json(400, { error: message })
      }
    }

    const approvalMatch = url.pathname.match(/^\/suggestions\/(\d{15,22})\/approval$/)
    if (approvalMatch && (request.method === 'GET' || request.method === 'POST')) {
      const denied = requireToken(request, ctx.config.announceToken, 'suggestions')
      if (denied) return denied
      const threadId = approvalMatch[1]
      if (request.method === 'GET') {
        const approval = ctx.store.suggestionApproval(threadId)
        return json(200, { ok: true, approval: approval ?? { status: 'none' } })
      }
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      const body = parsed.body
      try {
        const approval = await ctx.community.requestApproval(threadId, {
          decisionId: optionalString(body.decisionId, 'decisionId', 200),
          summary: optionalString(body.summary, 'summary', 1500),
          rationale: optionalString(body.rationale, 'rationale', 1024),
          progress: optionalString(body.progress, 'progress', 500),
          kind: optionalString(body.kind, 'kind', 20),
        })
        ctx.store.addAudit({
          actorId: 'dashboard',
          action: 'suggestion.http_approval',
          targetId: ctx.store.suggestion(threadId)?.author_id ?? threadId,
          detail: { threadId, kind: optionalString(body.kind, 'kind', 20) ?? null },
        })
        return json(200, { ok: true, approval: approval ?? { status: 'none' } })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.log.error(`HTTP suggestion approval failed: ${message}`)
        return json(400, { error: message })
      }
    }

    const approvalStatus = url.pathname.match(/^\/suggestions\/(\d{15,22})\/approval\/status$/)
    if (request.method === 'POST' && approvalStatus) {
      const denied = requireToken(request, ctx.config.announceToken, 'suggestions')
      if (denied) return denied
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      const body = parsed.body
      const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : ''
      if (!['approved', 'rejected'].includes(status)) {
        return json(400, { error: 'status must be approved or rejected' })
      }
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : ''
      try {
        const approval = await ctx.community.resolveApproval(
          approvalStatus[1],
          status as 'approved' | 'rejected',
          'dashboard',
          note || undefined,
        )
        ctx.store.addAudit({
          actorId: 'dashboard',
          action: 'suggestion.http_approval_status',
          targetId: ctx.store.suggestion(approvalStatus[1])?.author_id ?? approvalStatus[1],
          detail: { threadId: approvalStatus[1], status, hasNote: Boolean(note) },
        })
        return json(200, { ok: true, approval: approval ?? { status } })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        ctx.log.error(`HTTP suggestion approval update failed: ${message}`)
        return json(400, { error: message })
      }
    }

    if (request.method !== 'POST' || url.pathname !== '/announce') {
      return json(404, { error: 'not found' })
    }

    const denied = requireToken(request, ctx.config.announceToken, 'announcing')
    if (denied) return denied

    const parsed = await readJson(request)
    if (!parsed.ok) return parsed.response
    const body = parsed.body

    const title = typeof body.title === 'string' ? body.title.trim() : ''
    const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
    const channelKey = typeof body.channelKey === 'string' ? body.channelKey : 'announcements'
    const kind = typeof body.kind === 'string' ? body.kind : 'announcement'
    if (!title || title.length > 250) return json(400, { error: 'title must be 1-250 characters' })
    if (summary.length > 2000) return json(400, { error: 'summary must be at most 2000 characters' })
    if (!/^[a-z0-9-]+$/.test(channelKey)) return json(400, { error: 'invalid channelKey' })
    if (!KINDS.has(kind as AnnouncementKind)) return json(400, { error: 'invalid kind' })
    if (body.thread !== undefined && typeof body.thread !== 'boolean')
      return json(400, { error: 'thread must be boolean' })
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
    for (const [name, value] of [
      ['url', body.url],
      ['image', body.image],
    ] as const) {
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

    const guild =
      ctx.client.guilds.cache.get(ctx.config.guildId) ??
      (await ctx.client.guilds.fetch(ctx.config.guildId).catch(() => null))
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
        actorId: 'dashboard',
        native: body.native === true,
      })
      return json(result.skipped ? 200 : 201, result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.log.error(`HTTP announcement failed: ${message}`)
      return json(400, { error: message })
    }
  }

  const server = Bun.serve({
    hostname: ctx.config.httpHost,
    port: ctx.config.httpPort,
    async fetch(request) {
      const requestId = requestIdFor(request)
      const started = Date.now()
      let response: Response
      try {
        response = await route(request)
      } catch (error) {
        ctx.log.error('http.request failed', { requestId, error })
        response = json(500, { error: 'internal error' })
      }
      const tagged = withRequestId(response, requestId)
      logRequest(ctx.log, requestId, request, started, tagged.status)
      return tagged
    },
  })

  ctx.log.info(`HTTP API listening on http://${ctx.config.httpHost}:${server.port}`)
  return server
}
