import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { type DigestService, digestStatusFor } from './digest'
import { buildDeployAnnouncement, type DeployInput } from './deploy'
import { allowedRepos, createIssueIdempotent, type IssueRequest } from './issues'
import type { Logger } from './logger'
import type { Queue } from './queue'
import { sourceHealthFor } from './runtime'
import type { Store } from './store'
import type { AnnouncementKind, GithubWebhookSource, SourcesConfig, WebhookSource } from './types'
import { mapGithubWebhook, verifySignature } from './webhook-github'

export interface HttpContext {
  config: SourcesConfig
  store: Store
  queue: Queue
  log: Logger
  startedAt: number
  digests?: DigestService
  sync?: (input: { source?: string; backfill?: boolean }) => Promise<unknown>
  flush?: (limit?: number) => Promise<{ delivered: number; failed: number }>
}

const KINDS = new Set<AnnouncementKind>(['announcement', 'release', 'event', 'digest'])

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

function authorized(request: Request, token: string): boolean {
  const [scheme, value] = (request.headers.get('authorization') ?? '').split(' ')
  return scheme?.toLowerCase() === 'bearer' && Boolean(value) && safeEqual(value!, token)
}

async function readJson(
  request: Request,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const length = Number.parseInt(request.headers.get('content-length') ?? '0', 10)
  if (Number.isFinite(length) && length > 128_000)
    return { ok: false, response: json(413, { error: 'body too large' }) }
  try {
    return { ok: true, body: (await request.json()) as Record<string, unknown> }
  } catch {
    return { ok: false, response: json(400, { error: 'invalid JSON' }) }
  }
}

export function startHttp(ctx: HttpContext) {
  const webhooks = new Map<string, WebhookSource>()
  const githubWebhooks = new Map<string, GithubWebhookSource>()
  for (const source of ctx.config.sources) {
    if (source.enabled === false) continue
    if (source.type === 'webhook') webhooks.set(source.path, source)
    if (source.type === 'github-webhook') githubWebhooks.set(source.path, source)
  }
  const adminToken = ctx.config.adminToken

  function requireAdmin(request: Request): Response | undefined {
    if (!adminToken) return json(503, { error: 'control endpoints are disabled: set ADMIN_TOKEN' })
    if (!authorized(request, adminToken)) return json(401, { error: 'unauthorized' })
    return undefined
  }

  const route = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/health') {
      const webhookStats: Record<string, { ignored: number; repoMismatch: number; deduplicated: number }> = {}
      for (const entry of ctx.config.sources) {
        if (entry.type !== 'webhook' && entry.type !== 'github-webhook') continue
        webhookStats[entry.id] = {
          ignored: Number(ctx.store.get(`webhook.${entry.id}.ignored`) ?? 0),
          repoMismatch: Number(ctx.store.get(`webhook.${entry.id}.repoMismatch`) ?? 0),
          deduplicated: Number(ctx.store.get(`webhook.${entry.id}.deduplicated`) ?? 0),
        }
      }
      return json(200, {
        ok: true,
        uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
        sources: ctx.config.sources.filter((source) => source.enabled !== false).length,
        digests: ctx.config.digests.length,
        queue: ctx.queue.counts(),
        sourceHealth: sourceHealthFor(ctx.config, ctx.store),
        digestHealth: ctx.digests?.status() ?? digestStatusFor(ctx.config.digests, ctx.store),
        webhooks: webhookStats,
        lastPollAt: ctx.store.get('poll.lastAt'),
        lastDeliveryAt: ctx.store.get('delivery.lastAt'),
        lastError: ctx.store.get('poll.lastError'),
      })
    }

    // GitHub webhooks: HMAC verified, delivery-ID deduplicated. -----------
    const github = githubWebhooks.get(url.pathname)
    if (github) {
      if (request.method !== 'POST') return json(405, { error: 'method not allowed' })
      const secret = process.env[github.secretEnv]
      if (!secret) return json(503, { error: `webhook secret ${github.secretEnv} is not set` })
      const raw = await request.text()
      const signature = request.headers.get('x-hub-signature-256')
      if (!verifySignature(raw, secret, signature)) return json(401, { error: 'bad signature' })
      const event = request.headers.get('x-github-event') ?? ''
      const delivery = request.headers.get('x-github-delivery') ?? ''
      if (!delivery) return json(400, { error: 'missing X-GitHub-Delivery' })
      let payload: unknown
      try {
        payload = JSON.parse(raw)
      } catch {
        return json(400, { error: 'invalid JSON' })
      }
      const result = mapGithubWebhook(github, event, delivery, payload)
      if (result.ignored) {
        const keyBase = `webhook.${github.id}`
        ctx.store.set(keyBase + '.ignored', String(Number(ctx.store.get(keyBase + '.ignored') ?? 0) + 1))
        const reason = result.reason ?? 'ignored event'
        if (reason.startsWith('repo mismatch')) {
          ctx.store.set(keyBase + '.repoMismatch', String(Number(ctx.store.get(keyBase + '.repoMismatch') ?? 0) + 1))
          ctx.log.warn(`GitHub webhook ${github.id} ignored: ${reason}`)
        } else {
          ctx.log.info(`GitHub webhook ${github.id} ignored: ${reason}`)
        }
        return new Response(null, { status: 204 })
      }
      let queued = 0
      let deduplicated = 0
      for (const item of result.items) {
        const enqueued = ctx.queue.enqueue(item, new Date(), {
          dedupeGroup: github.dedupeGroup,
          ttlSeconds: github.ttlSeconds,
        })
        if (enqueued.queued) queued += 1
        else if (enqueued.dedupeDuplicate) {
          deduplicated += 1
          ctx.store.set(
            `webhook.${github.id}.deduplicated`,
            String(Number(ctx.store.get(`webhook.${github.id}.deduplicated`) ?? 0) + 1),
          )
          ctx.log.info(
            `GitHub webhook ${github.id}: duplicate ${item.externalId}${github.dedupeGroup ? ` (group ${github.dedupeGroup})` : ''}`,
          )
        }
      }
      ctx.log.info(`GitHub webhook ${github.id}: ${queued} queued from ${event}`)
      return json(202, { queued })
    }

    // Generic webhooks (bearer token per source). -----------------------
    const source = webhooks.get(url.pathname)
    if (source) {
      if (request.method !== 'POST') return json(405, { error: 'method not allowed' })
      const token = source.tokenEnv ? process.env[source.tokenEnv] : undefined
      if (!token || !authorized(request, token)) return json(401, { error: 'unauthorized' })
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      const body = parsed.body

      const title = typeof body.title === 'string' ? body.title.trim() : ''
      const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
      if (!title || title.length > 250) return json(400, { error: 'title must be 1-250 characters' })
      if (!summary || summary.length > 2000) return json(400, { error: 'summary must be 1-2000 characters' })
      if (body.kind !== undefined && !KINDS.has(body.kind as AnnouncementKind))
        return json(400, { error: 'invalid kind' })
      if (
        body.channelKey !== undefined &&
        (typeof body.channelKey !== 'string' || !/^[a-z0-9-]+$/.test(body.channelKey))
      ) {
        return json(400, { error: 'invalid channelKey' })
      }
      if (body.roleKey !== undefined && (typeof body.roleKey !== 'string' || !/^[a-z0-9-]+$/.test(body.roleKey))) {
        return json(400, { error: 'invalid roleKey' })
      }
      if (body.native !== undefined && typeof body.native !== 'boolean') {
        return json(400, { error: 'native must be a boolean' })
      }
      if (
        body.ttlSeconds !== undefined &&
        (typeof body.ttlSeconds !== 'number' ||
          !Number.isInteger(body.ttlSeconds) ||
          body.ttlSeconds < 1 ||
          body.ttlSeconds > 31_536_000)
      ) {
        return json(400, { error: 'ttlSeconds must be an integer between 1 and 31536000' })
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

      const result = ctx.queue.enqueue(item, new Date(), {
        ttlSeconds: (body.ttlSeconds as number | undefined) ?? source.ttlSeconds,
      })
      ctx.log.info(`Webhook ${source.id}: ${result.queued ? 'queued' : 'duplicate'} ${title}`)
      return json(result.queued ? 202 : 200, result)
    }

    // Admin control endpoints. -----------------------------------------
    const deadList = url.pathname === '/queue/dead'
    const control =
      deadList ||
      ['/sync', '/queue/flush', '/queue/retry', '/queue/discard', '/digest', '/issue', '/deploy'].includes(url.pathname)
    if (control) {
      const denied = requireAdmin(request)
      if (denied) return denied
      if (deadList) {
        if (request.method !== 'GET') return json(405, { error: 'method not allowed' })
        const source = url.searchParams.get('source')?.trim() || undefined
        const limitRaw = url.searchParams.get('limit')
        let limit = 50
        if (limitRaw !== null) {
          const parsedLimit = Number(limitRaw)
          if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
            return json(400, { error: 'limit must be an integer between 1 and 200' })
          }
          limit = parsedLimit
        }
        const items = ctx.store.listDead({ source, limit })
        return json(200, { ok: true, count: items.length, items })
      }
      if (request.method !== 'POST') return json(405, { error: 'method not allowed' })
    }

    if (url.pathname === '/sync') {
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      if (!ctx.sync) return json(503, { error: 'sync is not available' })
      const source = typeof parsed.body.source === 'string' ? parsed.body.source : 'all'
      const result = await ctx.sync({ source, backfill: parsed.body.backfill === true })
      return json(200, { ok: true, summary: `polled ${source}`, result })
    }

    if (url.pathname === '/queue/flush') {
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      if (!ctx.flush) return json(503, { error: 'flush is not available' })
      const limitRaw = Number(parsed.body.limit ?? 25)
      const limit = Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 50 ? limitRaw : 25
      const result = await ctx.flush(limit)
      return json(200, { ok: true, summary: `delivered ${result.delivered}`, ...result })
    }

    if (url.pathname === '/digest') {
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      if (!ctx.digests) return json(503, { error: 'no digests are configured' })
      const digest = ctx.digests.digestById(typeof parsed.body.id === 'string' ? parsed.body.id : undefined)
      if (!digest) return json(404, { error: 'unknown digest id' })
      const daysRaw = Number(parsed.body.days)
      const days = Number.isInteger(daysRaw) && daysRaw >= 1 && daysRaw <= 30 ? daysRaw : undefined
      if (parsed.body.preview === true) {
        const rendered = await ctx.digests.render(digest, { days })
        return json(200, { ok: true, preview: true, id: digest.id, count: rendered.count, summary: rendered.summary })
      }
      const result = await ctx.digests.post(digest, { days })
      return json(200, {
        ok: true,
        id: digest.id,
        posted: result.posted,
        count: result.count,
        summary: result.summary,
      })
    }

    if (url.pathname === '/queue/retry') {
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      const { ids, source, limit, force } = parsed.body
      if (
        ids !== undefined &&
        (!Array.isArray(ids) ||
          ids.length === 0 ||
          ids.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id <= 0))
      ) {
        return json(400, { error: 'ids must be a non-empty array of positive integers' })
      }
      if (source !== undefined && (typeof source !== 'string' || !source.trim())) {
        return json(400, { error: 'source must be a non-empty string' })
      }
      if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 200)) {
        return json(400, { error: 'limit must be an integer between 1 and 200' })
      }
      if (force !== undefined && typeof force !== 'boolean') {
        return json(400, { error: 'force must be a boolean' })
      }
      const retried = ctx.store.retryDead({
        ids: ids as number[] | undefined,
        source: typeof source === 'string' ? source.trim() : undefined,
        limit: limit as number | undefined,
        force: force === true,
      })
      return json(200, { ok: true, retried, count: retried })
    }

    if (url.pathname === '/queue/discard') {
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      const ids = parsed.body.ids
      if (
        !Array.isArray(ids) ||
        ids.length === 0 ||
        ids.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id <= 0)
      ) {
        return json(400, { error: 'ids must be a non-empty array of positive integers' })
      }
      const discarded = ctx.store.discardDead(ids as number[])
      return json(200, { ok: true, discarded, count: discarded })
    }

    if (url.pathname === '/issue') {
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      if (parsed.body.forceNew !== undefined && typeof parsed.body.forceNew !== 'boolean') {
        return json(400, { error: 'forceNew must be a boolean' })
      }
      const input: IssueRequest = {
        repo: String(parsed.body.repo ?? ''),
        title: String(parsed.body.title ?? ''),
        body: String(parsed.body.body ?? ''),
        labels: Array.isArray(parsed.body.labels) ? parsed.body.labels.map(String) : undefined,
        externalId: typeof parsed.body.externalId === 'string' ? parsed.body.externalId : undefined,
      }
      const result = await createIssueIdempotent(input, {
        store: ctx.store,
        token: process.env.GITHUB_ISSUE_TOKEN,
        allow: allowedRepos(process.env.ISSUE_REPOS),
        forceNew: parsed.body.forceNew === true,
      })
      const { httpStatus, ...body } = result
      return json(httpStatus ?? (result.ok ? 201 : 400), body)
    }

    if (url.pathname === '/deploy') {
      const parsed = await readJson(request)
      if (!parsed.ok) return parsed.response
      const deploy = parsed.body as DeployInput
      const announcement = buildDeployAnnouncement(deploy, ctx.store, {
        repo: process.env.DEPLOY_REPO,
        channelKey: typeof deploy.channelKey === 'string' ? deploy.channelKey : undefined,
      })
      if (!announcement) return json(400, { error: 'deploy needs a repo and a commit' })
      const result = ctx.queue.enqueue(announcement)
      return json(result.queued ? 202 : 200, { ok: true, queued: result.queued, dueAt: result.dueAt })
    }

    return json(404, { error: 'not found' })
  }

  const server = Bun.serve({
    hostname: ctx.config.http.host,
    port: ctx.config.http.port,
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

  ctx.log.info(`Webhook API listening on http://${ctx.config.http.host}:${server.port}`)
  return server
}
