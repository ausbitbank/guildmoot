import type { Queue } from './queue'
import type { Store } from './store'
import type { DigestConfig } from './types'
import { firstLine, truncate } from './format'

export function buildDigest(
  items: { title: string; summary: string; url?: string }[],
  maxItems = 8,
): string {
  const lines: string[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const key = item.url ?? item.title
    if (seen.has(key)) continue
    seen.add(key)
    const title = item.url ? `[${item.title}](${item.url})` : item.title
    const summary = firstLine(item.summary, 140)
    lines.push(`• ${title}${summary ? ` — ${summary}` : ''}`)
    if (lines.length >= maxItems) break
  }
  return truncate(lines.join('\n'), 1900)
}

export function digestExternalId(digest: DigestConfig, since: Date): string {
  return `digest:${digest.id}:${since.toISOString()}`
}

export class DigestService {
  constructor(
    private readonly digests: DigestConfig[],
    private readonly store: Store,
    private readonly queue: Queue,
    private readonly log: { info(message: string): void; warn(message: string): void },
  ) {}

  runDue(now = new Date()): number {
    let queued = 0
    for (const digest of this.digests) {
      const last = this.store.get(`digest.${digest.id}.lastAt`)
      if (last && now.getTime() - Date.parse(last) < digest.intervalHours * 3_600_000) continue

      const since = new Date(now.getTime() - digest.windowHours * 3_600_000)
      const allowed = digest.sources ? new Set(digest.sources) : undefined
      const items = this.store
        .recentSent(since.toISOString(), 50)
        .filter((item) => item.source !== 'digest' && (!allowed || allowed.has(item.source)))
      this.store.set(`digest.${digest.id}.lastAt`, now.toISOString())

      if (items.length === 0) {
        this.log.info(`Digest ${digest.id}: no items in the window`)
        continue
      }

      const summary = buildDigest(items, digest.maxItems)
      const result = this.queue.enqueue(
        {
          source: 'digest',
          externalId: digestExternalId(digest, since),
          title: digest.title,
          summary,
          channelKey: digest.channelKey,
          kind: digest.kind ?? 'digest',
        },
        now,
      )
      if (result.queued) {
        queued += 1
        this.log.info(`Digest ${digest.id}: queued ${items.length} item(s)`)
      } else {
        this.log.warn(`Digest ${digest.id}: duplicate for this window`)
      }
    }
    return queued
  }
}
