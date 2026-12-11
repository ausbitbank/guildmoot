import { XMLParser } from 'fast-xml-parser'
import { absoluteUrl, stripHtml, truncate } from '../format'
import { USER_AGENT } from '../http-json'
import type { Announcement, RssSource } from '../types'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: true,
  parseTagValue: false,
  processEntities: true,
})

type XmlNode = Record<string, unknown>

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function xmlText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map(xmlText).join(' ')
  if (value && typeof value === 'object') {
    const node = value as XmlNode
    if (typeof node['#text'] === 'string') return node['#text']
    if (typeof node['@_href'] === 'string') return node['@_href']
    if (typeof node['@_url'] === 'string') return node['@_url']
  }
  return ''
}

function linkOf(item: XmlNode, base?: string): string | undefined {
  const raw = item.link
  if (typeof raw === 'string' && raw.trim()) return absoluteUrl(raw.trim(), base)
  for (const link of asArray(raw as XmlNode | XmlNode[] | undefined)) {
    if (typeof link !== 'object') continue
    const rel = typeof link['@_rel'] === 'string' ? link['@_rel'] : 'alternate'
    if (rel !== 'alternate') continue
    const href = link['@_href']
    if (typeof href === 'string') return absoluteUrl(href, base)
  }
  return undefined
}

function idOf(item: XmlNode, link?: string): string | undefined {
  const guid = xmlText(item.guid).trim()
  if (guid) return guid
  const id = xmlText(item.id).trim()
  if (id) return id
  return link
}

function mediaGroupOf(item: XmlNode): XmlNode | undefined {
  const group = item['media:group']
  const node = Array.isArray(group) ? group[0] : group
  return node && typeof node === 'object' ? (node as XmlNode) : undefined
}

function summaryOf(item: XmlNode, title: string): string {
  const group = mediaGroupOf(item)
  const candidates: unknown[] = [
    item.description,
    item.summary,
    item['content:encoded'],
    item.content,
    item['media:description'],
    group?.['media:description'],
  ]
  for (const value of candidates) {
    const raw = xmlText(value)
    if (!raw.trim()) continue
    const summary = truncate(stripHtml(raw), 1800)
    // Many feeds repeat the title in the description. Do not echo it back.
    if (summary.toLowerCase() === title.toLowerCase()) continue
    return summary
  }
  return ''
}

function imageOf(item: XmlNode, base?: string): string | undefined {
  const group = mediaGroupOf(item)
  const media = [
    ...asArray(item['media:thumbnail'] as XmlNode | XmlNode[] | undefined),
    ...asArray(group?.['media:thumbnail'] as XmlNode | XmlNode[] | undefined),
    ...asArray(item['itunes:image'] as XmlNode | XmlNode[] | undefined),
    ...asArray(item['media:content'] as XmlNode | XmlNode[] | undefined),
    ...asArray(group?.['media:content'] as XmlNode | XmlNode[] | undefined),
  ].filter((candidate) => {
    if (!candidate || typeof candidate !== 'object') return false
    const type = candidate['@_type']
    return typeof type !== 'string' || !type || type.startsWith('image/')
  })
  const enclosures = asArray(item.enclosure as XmlNode | XmlNode[] | undefined).filter((candidate) => {
    if (!candidate || typeof candidate !== 'object') return false
    const type = candidate['@_type']
    return typeof type !== 'string' || type.startsWith('image/')
  })
  for (const candidate of [...media, ...enclosures]) {
    if (!candidate || typeof candidate !== 'object') continue
    const href = candidate['@_url'] ?? candidate['@_href']
    if (typeof href === 'string') {
      const resolved = absoluteUrl(href, base)
      if (resolved) return resolved
    }
  }
  // YouTube thumbnails are predictable when the feed omits media:thumbnail.
  const videoId = xmlText(item['yt:videoId']).trim()
  if (videoId) return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
  return undefined
}

function dateOf(item: XmlNode): string | undefined {
  for (const key of ['pubDate', 'published', 'updated', 'dc:date']) {
    const value = xmlText(item[key]).trim()
    if (value) {
      const parsed = Date.parse(value)
      if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
    }
  }
  return undefined
}

function itemsFrom(document: XmlNode): XmlNode[] {
  if (document.rss) {
    const channel = document.rss as XmlNode
    const rssChannel = channel.channel as XmlNode | undefined
    return asArray(rssChannel?.item as XmlNode | XmlNode[] | undefined)
  }
  if (document.feed) {
    const feed = document.feed as XmlNode
    return asArray(feed.entry as XmlNode | XmlNode[] | undefined)
  }
  const rdf = document['rdf:RDF'] as XmlNode | undefined
  if (rdf) return asArray(rdf.item as XmlNode | XmlNode[] | undefined)
  return []
}

export function parseRss(xml: string, source: RssSource, base?: string): Announcement[] {
  const document = parser.parse(xml) as XmlNode
  const baseUrl = base
  const include = source.include ? new RegExp(source.include, 'i') : undefined
  const exclude = source.exclude ? new RegExp(source.exclude, 'i') : undefined
  const limit = source.limit ?? 10
  const out: Announcement[] = []

  for (const item of itemsFrom(document)) {
    const link = linkOf(item, baseUrl)
    const id = idOf(item, link)
    const title = stripHtml(xmlText(item.title)).trim()
    if (!id || !title) continue
    const summary = summaryOf(item, title)
    // Filters run over everything a feed exposes, so includes can target a
    // category or a URL section, not just words in the title.
    const categories = asArray(item.category as unknown)
      .map((value) => xmlText(value))
      .join(' ')
    const haystack = [title, summary, categories, link ?? ''].join('\n')
    if (include && !include.test(haystack)) continue
    if (exclude && exclude.test(haystack)) continue
    out.push({
      source: source.id,
      externalId: id,
      title: truncate(title, 250),
      summary,
      url: link,
      image: imageOf(item, baseUrl),
      kind: source.kind,
      channelKey: source.channelKey,
      thread: source.thread,
      roleKey: source.roleKey,
      native: source.native,
      publishedAt: dateOf(item),
    })
    if (out.length >= limit) break
  }
  return out
}

export async function fetchRss(source: RssSource, fetchImpl: typeof fetch = fetch): Promise<Announcement[]> {
  const response = await fetchImpl(source.url, {
    headers: {
      'user-agent': USER_AGENT,
      accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
    },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`RSS ${source.id}: HTTP ${response.status}`)
  return parseRss(await response.text(), source, source.url)
}
