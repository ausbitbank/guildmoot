import { firstLine, truncate } from '../format'
import { USER_AGENT } from '../http-json'
import type { Announcement, XSource } from '../types'

/**
 * FxTwitter exposes a public JSON view of an X profile. It is not an official
 * X API, but it needs no credentials and returns the same media metadata that
 * the public widget uses.
 */
const DEFAULT_ENDPOINT = 'https://api.fxtwitter.com/2/profile/{screenName}/statuses'

interface XMedia {
  type?: string
  url?: string
  thumbnail_url?: string
  altText?: string | null
}

interface XStatus {
  type?: string
  id?: string
  url?: string
  text?: string
  created_at?: string
  created_timestamp?: number
  replying_to?: unknown
  media?: { all?: XMedia[] }
  author?: { screen_name?: string; name?: string }
}

interface XProfileResponse {
  code?: number
  message?: string
  results?: XStatus[]
}

function endpointFor(source: XSource): string {
  const template = source.url ?? DEFAULT_ENDPOINT
  return template.includes('{screenName}')
    ? template.replaceAll('{screenName}', encodeURIComponent(source.screenName))
    : template
}

function withRepliesEndpoint(endpoint: string): string {
  return `${endpoint}${endpoint.includes('?') ? '&' : '?'}with_replies=1`
}

function wait(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

function imageOf(status: XStatus): string | undefined {
  for (const media of status.media?.all ?? []) {
    if (media.thumbnail_url) return media.thumbnail_url
    if (media.type === 'photo' && media.url) return media.url
  }
  return undefined
}

function titleOf(status: XStatus, handle: string): string {
  const line = firstLine(status.text ?? '', 250)
  if (line) return line
  const video = (status.media?.all ?? []).some((media) => media.type === 'video' || media.type === 'gif')
  return video ? `New video from @${handle}` : `New post from @${handle}`
}

function summaryOf(status: XStatus, title: string): string {
  const text = (status.text ?? '').replace(/\r\n/g, '\n').trim()
  if (!text) return ''
  const lines = text.split('\n')
  const firstLine = lines[0]?.trim() ?? ''
  const rest = lines.slice(1).join('\n').trim()
  if (firstLine.toLowerCase() === title.toLowerCase() && rest) return truncate(rest, 1800)
  if (text.toLowerCase() === title.toLowerCase()) return ''
  // A single very long line is truncated in the title. Keep the full text in
  // the body so nothing is lost.
  if (!rest && text.length > title.length) return truncate(text, 1800)
  return ''
}

function dateOf(status: XStatus): string | undefined {
  if (typeof status.created_timestamp === 'number' && Number.isFinite(status.created_timestamp)) {
    return new Date(status.created_timestamp * 1_000).toISOString()
  }
  if (status.created_at) {
    const parsed = Date.parse(status.created_at)
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  return undefined
}

export function parseXProfile(payload: unknown, source: XSource): Announcement[] {
  const body = payload as XProfileResponse
  if (!body || typeof body !== 'object' || !Array.isArray(body.results)) {
    throw new Error(`X ${source.id}: unexpected response`)
  }
  const handle = source.screenName
  const limit = source.limit ?? 10
  const out: Announcement[] = []

  for (const status of body.results) {
    if (status.type !== undefined && status.type !== 'status') continue
    // FxTwitter's profile timeline mixes in retweets and recommended accounts.
    // Post only statuses authored by the configured handle; otherwise the
    // channel echoes unrelated people.
    const author = status.author?.screen_name
    if (author && author.toLowerCase() !== handle.toLowerCase()) continue
    if (!status.id || !status.url) continue
    if (status.replying_to && !source.replies) continue
    const title = titleOf(status, handle)
    out.push({
      source: source.id,
      externalId: `x:${status.id}`,
      title,
      summary: summaryOf(status, title),
      url: status.url,
      image: imageOf(status),
      kind: source.kind,
      channelKey: source.channelKey,
      thread: source.thread,
      roleKey: source.roleKey,
      native: source.native,
      publishedAt: dateOf(status),
    })
    if (out.length >= limit) break
  }
  return out
}

export async function fetchXProfile(
  source: XSource,
  fetchImpl: typeof fetch = fetch,
  retryDelayMs = 2_000,
): Promise<Announcement[]> {
  const endpoint = endpointFor(source)
  const attempts = 4
  let lastError: Error | undefined
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      // FxTwitter intermittently returns 404/500 while its statuses query is
      // unhealthy. Retry with backoff and alternate the replies query, which
      // takes a separate upstream path and can succeed when the default does.
      const url = attempt % 2 === 1 ? withRepliesEndpoint(endpoint) : endpoint
      const response = await fetchImpl(url, {
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      })
      if (response.status === 404 || response.status === 429 || response.status >= 500) {
        lastError = new Error(`X ${source.id}: HTTP ${response.status}`)
      } else if (!response.ok) {
        throw new Error(`X ${source.id}: HTTP ${response.status}`)
      } else {
        const payload = (await response.json()) as XProfileResponse
        if (typeof payload.code === 'number' && payload.code !== 200) {
          throw new Error(`X ${source.id}: ${payload.message ?? `code ${payload.code}`}`)
        }
        return parseXProfile(payload, source)
      }
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
    if (attempt < attempts - 1 && retryDelayMs > 0) {
      await wait(retryDelayMs * 2 ** attempt)
    }
  }
  throw lastError ?? new Error(`X ${source.id}: request failed`)
}
