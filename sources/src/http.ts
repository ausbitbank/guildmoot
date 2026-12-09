import { createHash, timingSafeEqual } from 'node:crypto'
import type { Logger } from './logger'
import type { Queue } from './queue'
import type { Store } from './store'
import type { AnnouncementKind, SourcesConfig, WebhookSource } from './types'

export interface HttpContext {
  config: SourcesConfig
  store: Store
  queue: Queue
  log: Logger
  startedAt: number
}

const KINDS = new Set<AnnouncementKind>(['announcement', 'release', 'event', 'digest'])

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

function authorized(request: Request, token: string): boolean {
  const [scheme, value] = (request.headers.get('authorization') ?? '').split(' ')
  return scheme?.toLowerCase() === 'bearer' && Boolean(value) && safeEqual(value!, token)
}

export function startHttp(ctx: HttpContext) {
  const webhooks = new Map<string, WebhookSource>()
  for (const source of ctx.config.sources) {
    if (source.type === 'webhook' && source.enabled !== false) webhooks.set(source.path, source)
  }

  const server = Bun.serve({
    hostname: ctx.config.http.host,
    port: ctx.config.http.port,
    async fetch(request) {
      const url = new URL(request.url)

      if (request.method === 'GET' && url.pathname === '/health') {
        return json(200, {
          ok: true,
          uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
          sources: ctx.config.sources.filter((source) => source.enabled !== false).length,
          digests: ctx.config.digests.length,
          queue: ctx.queue.counts(),
          lastPollAt: ctx.store.get('poll.lastAt'),
          lastDeliveryAt: ctx.store.get('delivery.lastAt'),
        })
      }

      const source = webhooks.get(url.pathname)
      if (!source) return json(404, { error: 'not found' })
      if (request.method !== 'POST') return json(405, { error: 'method not allowed' })

      const token = source.tokenEnv ? process.env[source.tokenEnv] : undefined
      if (!token || !authorized(request, token)) return json(401, { error: 'unauthorized' })

      const length = Number.parseInt(request.headers.get('content-length') ?? '0', 10)
      if (Number.isFinite(length) && length > 64_000) return json(413, { error: 'body too large' })

      let body: Record<string, unknown>
      try {
        body = (await request.json()) as Record<string, unknown>
      } catch {
        return json(400, { error: 'invalid JSON' })
      }

      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
      if (!title || title.length > 250) return json(400, { error: 'title must be 1-250 characters' })
      if (!summary || summary.length > 2000) return json(400, { error: 'summary must be 1-2000 characters' })
      if (body.kind !== undefined && !KINDS.has(body.kind as AnnouncementKind)) return json(400, { error: 'invalid kind' })
      if (body.channelKey !== undefined && (typeof body.channelKey !== 'string' || !/^[a-z0-9-]+$/.test(body.channelKey))) {
        return json(400, { error: 'invalid channelKey' })
      }
      if (body.roleKey !== undefined && (typeof body.roleKey !== 'string' || !/^[a-z0-9-]+$/.test(body.roleKey))) {
        return json(400, { error: 'invalid roleKey' })
      }
      if (body.native !== undefined && typeof body.native !== 'boolean') {
        return json(400, { error: 'native must be a boolean' })
      }
      for (const field of ['url', 'image'] as const) {
        if (body[field] === undefined) continue
        if (typeof body[field] !== 'string' || !/^https?:\/\//.test(body[field] as string)) {
          return json(400, { error: `${field} must be an absolute http(s) URL` })
        }
      }

      const externalId =
        (typeof body.externalId === 'string' && body.externalId.trim()) ||
        request.headers.get('idempotency-key') ||
        createHash('sha256').update(JSON.stringify(body)).digest('hex')

      const item = {
        source: source.id,
        externalId,
        title,
        summary,
        url: typeof body.url === 'string' ? body.url : undefined,
        image: typeof body.image === 'string' ? body.image : undefined,
        kind: (body.kind as AnnouncementKind | undefined) ?? source.kind,
        channelKey: typeof body.channelKey === 'string' ? body.channelKey : source.channelKey,
        thread: typeof body.thread === 'boolean' ? body.thread : source.thread,
        roleKey: typeof body.roleKey === 'string' ? body.roleKey : source.roleKey,
        native: typeof body.native === 'boolean' ? body.native : source.native,
        publishedAt: new Date().toISOString(),
      }

      const result = ctx.queue.enqueue(item)
      ctx.log.info(`Webhook ${source.id}: ${result.queued ? 'queued' : 'duplicate'} ${title}`)
      return json(result.queued ? 202 : 200, result)
    },
  })

  ctx.log.info(`Webhook API listening on http://${ctx.config.http.host}:${server.port}`)
  return server
}
