import type { Store } from './store'
import type { Announcement, QueuedItem } from './types'

/** Spacing is per channel: one busy feed must not delay another channel's posts. */
export function lastScheduledKey(channelKey: string | undefined): string {
  return `queue.lastScheduledAt.${channelKey ?? 'default'}`
}

export function scheduleDueAt(now: Date, lastScheduledAt: string | undefined, minGapMs: number): string {
  const nowMs = now.getTime()
  const last = lastScheduledAt ? Date.parse(lastScheduledAt) : Number.NaN
  const base = Number.isFinite(last) ? Math.max(nowMs, last + minGapMs) : nowMs
  return new Date(base).toISOString()
}

export function retryAt(attempt: number, now = new Date()): string | null {
  const minutes = [1, 5, 15, 60][Math.min(attempt - 1, 3)]
  if (!minutes) return null
  return new Date(now.getTime() + minutes * 60_000).toISOString()
}

export interface QueueEnqueueOptions {
  ttlSeconds?: number
  expiresAt?: string
  dedupeGroup?: string
}

export class Queue {
  constructor(
    private readonly store: Store,
    private readonly minGapSeconds: number,
    private readonly maxAttempts: number,
  ) {}

  enqueue(
    item: Announcement,
    now = new Date(),
    options: QueueEnqueueOptions = {},
  ): { queued: boolean; dueAt: string; expiresAt?: string; dedupeDuplicate: boolean } {
    const key = lastScheduledKey(item.channelKey)
    const lastScheduled = this.store.get(key)
    const lastSent = this.store.lastSentAt(item.channelKey)
    const usableSent = lastSent && Date.parse(lastSent) <= now.getTime() ? lastSent : undefined
    const last = lastScheduled ?? usableSent
    const gapBase =
      lastScheduled && usableSent && Date.parse(usableSent) > Date.parse(lastScheduled) ? usableSent : last
    const dueAt = scheduleDueAt(now, gapBase, this.minGapSeconds * 1000)
    const expiresAt =
      options.expiresAt ??
      (options.ttlSeconds && options.ttlSeconds > 0
        ? new Date(now.getTime() + options.ttlSeconds * 1000).toISOString()
        : undefined)
    const queued = this.store.enqueue(item, dueAt, {
      expiresAt,
      dedupeGroup: options.dedupeGroup,
      createdAt: now.toISOString(),
    })
    const dedupeDuplicate =
      !queued &&
      Boolean(options.dedupeGroup && item.dedupeKey) &&
      this.store.hasDedupe(options.dedupeGroup!, item.dedupeKey!)
    if (queued) this.store.set(key, dueAt)
    return { queued, dueAt, expiresAt, dedupeDuplicate }
  }

  drain(limit: number, now = new Date()): QueuedItem[] {
    return this.store.due(now.toISOString(), limit)
  }

  /** Ignores the minimum post gap for a deliberate flush. */
  flush(limit: number, now = new Date()): QueuedItem[] {
    return this.store.flushDue(limit, now.toISOString())
  }

  markSent(item: QueuedItem): void {
    this.store.markSent(item.id)
  }

  markFailed(item: QueuedItem, error: string, now = new Date()): 'retry' | 'dead' {
    const attempt = item.attempts + 1
    if (attempt >= this.maxAttempts) {
      this.store.markFailed(item.id, error, null)
      return 'dead'
    }
    this.store.markFailed(item.id, error, retryAt(attempt, now))
    return 'retry'
  }

  markDead(item: QueuedItem, error: string): void {
    this.store.markFailed(item.id, error, null)
  }

  counts(now = new Date()) {
    return this.store.counts(now)
  }
}
