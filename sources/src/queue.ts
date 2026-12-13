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

export class Queue {
  constructor(
    private readonly store: Store,
    private readonly minGapSeconds: number,
    private readonly maxAttempts: number,
  ) {}

  enqueue(item: Announcement, now = new Date()): { queued: boolean; dueAt: string } {
    const key = lastScheduledKey(item.channelKey)
    const last = this.store.get(key) ?? this.store.lastSentAt(item.channelKey)
    const dueAt = scheduleDueAt(now, last, this.minGapSeconds * 1000)
    const queued = this.store.enqueue(item, dueAt)
    if (queued) this.store.set(key, dueAt)
    return { queued, dueAt }
  }

  drain(limit: number, now = new Date()): QueuedItem[] {
    return this.store.due(now.toISOString(), limit)
  }

  /** Ignores the minimum post gap for a deliberate flush. */
  flush(limit: number): QueuedItem[] {
    return this.store.flushDue(limit)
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

  counts() {
    return this.store.counts()
  }
}
