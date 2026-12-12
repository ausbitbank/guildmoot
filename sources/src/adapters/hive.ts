import { firstLine, stripHtml, truncate } from '../format'
import { USER_AGENT } from '../http-json'
import type { Announcement, AnnouncementKind, HivePostType, HiveSource } from '../types'

/**
 * Reads a public Hive account feed. No key is needed and nothing is signed.
 * Classification is tag-driven (`devlog-*`, `tour-*`, `launch-*`) with a title
 * fallback, matching how these posts are published.
 */

interface HivePost {
  author: string
  permlink: string
  title: string
  body: string
  category?: string
  created: string
  updated?: string
  depth?: number
  json_metadata?: string | Record<string, unknown>
}

const DEFAULT_API = 'https://api.hive.blog'
const DEFAULT_FRONTEND = 'https://banksia.io'
const DEFAULT_TYPES: HivePostType[] = ['devlog', 'tour', 'release']

function parseMetadata(value: HivePost['json_metadata']): Record<string, unknown> {
  if (!value) return {}
  if (typeof value === 'object') return value
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  if (typeof value === 'string') return [value]
  return []
}

export function hiveTags(post: HivePost): string[] {
  const metadata = parseMetadata(post.json_metadata)
  const tags = [...stringArray(metadata.tags), ...(typeof post.category === 'string' ? [post.category] : [])]
    .map((tag) => tag.trim().toLowerCase())
    .filter(Boolean)
  return [...new Set(tags)]
}

export function classifyHivePost(post: HivePost): HivePostType {
  const tags = hiveTags(post)
  const title = String(post.title ?? '')
  const has = (predicate: (tag: string) => boolean) => tags.some(predicate)
  if (has((tag) => tag === 'devlog' || tag.startsWith('devlog-'))) return 'devlog'
  if (has((tag) => tag === 'tour' || tag === 'feature-tour' || tag === 'feature-tours' || tag.startsWith('tour-'))) {
    return 'tour'
  }
  if (/^feature tour\b/i.test(title)) return 'tour'
  if (has((tag) => tag === 'launch' || tag === 'launch-note' || tag === 'release' || tag.startsWith('launch-'))) {
    return 'release'
  }
  return 'post'
}

export function hivePostUrl(author: string, permlink: string, frontend = DEFAULT_FRONTEND): string {
  return `${frontend.replace(/\/+$/, '')}/@${author}/${permlink}`
}

function imageFor(post: HivePost, metadata: Record<string, unknown>): string | undefined {
  for (const key of ['image', 'images']) {
    for (const candidate of stringArray(metadata[key])) {
      if (/^https?:\/\//.test(candidate)) return candidate
    }
  }
  if (typeof metadata.thumbnail === 'string' && /^https?:\/\//.test(metadata.thumbnail)) return metadata.thumbnail
  const match = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(post.body ?? '')
  return match?.[1]
}

export function mapHivePost(source: HiveSource, post: HivePost): Announcement | null {
  if (typeof post.depth === 'number' && post.depth !== 0) return null
  const type = classifyHivePost(post)
  // 'post' is opt-in: the default types stay devlog/tour/release, but a source
  // that explicitly lists 'post' gets the author's untagged posts too.
  const allowed = source.types?.length ? source.types : DEFAULT_TYPES
  if (!allowed.includes(type)) return null

  const metadata = parseMetadata(post.json_metadata)
  const title = truncate(String(post.title ?? '').trim() || post.permlink, 250)
  const metaDescription = typeof metadata.description === 'string' ? metadata.description : ''
  const summary = truncate(metaDescription.trim() || stripHtml(firstLine(post.body ?? '', 280)), 1800)
  const kind: AnnouncementKind = type === 'release' ? 'release' : 'announcement'

  return {
    source: source.id,
    externalId: `hive:${post.author}/${post.permlink}`,
    title,
    summary: summary || title,
    url: hivePostUrl(post.author, post.permlink, source.frontend),
    image: imageFor(post, metadata),
    kind: source.kind ?? kind,
    channelKey: source.channelKey,
    thread: source.thread,
    roleKey: source.roleKey,
    publishedAt: String(post.created ?? post.updated ?? new Date().toISOString()),
  }
}

export async function fetchHive(
  source: HiveSource,
  options: { fetchImpl?: typeof fetch; limit?: number } = {},
): Promise<Announcement[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const api = (source.api ?? DEFAULT_API).replace(/\/+$/, '')
  const limit = options.limit ?? source.limit ?? 10
  const response = await fetchImpl(api, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'bridge.get_account_posts',
      params: { sort: 'posts', account: source.account, limit },
      id: 1,
    }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`Hive ${api}: HTTP ${response.status}`)
  const payload = (await response.json()) as { result?: HivePost[]; error?: { message?: string } }
  if (payload.error) throw new Error(`Hive: ${payload.error.message ?? 'RPC error'}`)
  const posts = Array.isArray(payload.result) ? payload.result : []
  const items: Announcement[] = []
  for (const post of posts) {
    const item = mapHivePost(source, post)
    if (item) items.push(item)
  }
  return items
}
