import type { Queue } from './queue'
import type { Store } from './store'
import type { AlertConfig, DigestConfig, DigestSection } from './types'
import { cronMatches, localSlotKey, parseCron, type ParsedCron } from './schedule'
import { firstLine, truncate } from './format'
import { USER_AGENT } from './http-json'

export interface PullRequestSummary {
  number: number
  title: string
  url: string
  author: string
  labels: string[]
  mergedAt?: string
}

export interface DigestStatus {
  id: string
  catchUpMinutes: number
  lastAttemptAt?: string
  lastSuccessAt?: string
  lastError?: string
  lastErrorAt?: string
  consecutiveFailures: number
  lastSlot?: string
  lastSlotAt?: string
  lastAt?: string
}

export function digestStatusFor(digests: DigestConfig[], store: Store): Record<string, DigestStatus> {
  const status: Record<string, DigestStatus> = {}
  for (const digest of digests) {
    const prefix = `digest.${digest.id}.`
    const consecutive = Number(store.get(prefix + 'consecutiveFailures') ?? '0')
    status[digest.id] = {
      id: digest.id,
      catchUpMinutes: digest.catchUpMinutes ?? 60,
      lastAttemptAt: store.get(prefix + 'lastAttemptAt'),
      lastSuccessAt: store.get(prefix + 'lastSuccessAt'),
      lastError: store.get(prefix + 'lastError'),
      lastErrorAt: store.get(prefix + 'lastErrorAt'),
      consecutiveFailures: Number.isFinite(consecutive) ? consecutive : 0,
      lastSlot: store.get(prefix + 'lastSlot'),
      lastSlotAt: store.get(prefix + 'lastSlotAt'),
      lastAt: store.get(prefix + 'lastAt'),
    }
  }
  return status
}

function intervalSlotKey(digest: DigestConfig, index: number): string {
  return `interval:${digest.id}:${digest.intervalHours}h:${index}`
}

export interface CommunityPulse {
  windowDays: number
  joins: number
  helpPosts: number
  helpSolved: number
  suggestions: number
  suggestionStatuses: Record<string, number>
  warnings: number
  openReports: number
}

export const DEFAULT_SECTIONS: DigestSection[] = [
  { name: 'Features', labels: ['feature', 'enhancement'] },
  { name: 'Fixes', labels: ['bug', 'fix'] },
  { name: 'Docs', labels: ['documentation', 'docs'] },
  { name: 'Under the hood', labels: ['chore', 'refactor', 'ci', 'dependencies', 'internal'] },
]

export function sectionsFor(digest: DigestConfig): DigestSection[] {
  return digest.sections?.length ? digest.sections : DEFAULT_SECTIONS
}

/**
 * Buckets merged pull requests by label. The first matching section wins, so a
 * PR labelled both `feature` and `bug` is not counted twice. Unmatched PRs fall
 * into "Other" and are still reported rather than dropped.
 */
export function groupPullRequests(
  prs: PullRequestSummary[],
  sections: DigestSection[] = DEFAULT_SECTIONS,
  maxPerSection = 8,
): { section: DigestSection; items: PullRequestSummary[]; total: number }[] {
  const buckets = sections.map((section) => ({ section, items: [] as PullRequestSummary[], total: 0 }))
  const other = { section: { name: 'Other', labels: [] as string[] }, items: [] as PullRequestSummary[], total: 0 }

  for (const pr of prs) {
    const labels = pr.labels.map((label) => label.toLowerCase())
    const match = buckets.find((bucket) => bucket.section.labels.some((label) => labels.includes(label)))
    const target = match ?? other
    target.total += 1
    if (target.items.length < maxPerSection) target.items.push(pr)
  }

  return [...buckets, other].filter((bucket) => bucket.total > 0)
}

export function contributorList(prs: PullRequestSummary[], max = 20): string[] {
  return [...new Set(prs.map((pr) => pr.author).filter((author) => author && author !== 'unknown'))].slice(0, max)
}

export function formatPulse(pulse: CommunityPulse): string {
  const statuses = Object.entries(pulse.suggestionStatuses)
    .map(([status, count]) => `${count} ${status}`)
    .join(' · ')
  return [
    '**Community pulse**',
    `Joins ${pulse.joins} · Help ${pulse.helpSolved}/${pulse.helpPosts} solved · Suggestions ${pulse.suggestions}${statuses ? ` (${statuses})` : ''}`,
    `Open reports ${pulse.openReports} · Warnings ${pulse.warnings}`,
  ].join('\n')
}

export function buildMergedDigestMarkdown(input: {
  prs: PullRequestSummary[]
  sections?: DigestSection[]
  maxPerSection?: number
  pulse?: CommunityPulse
  repo?: string
  since?: Date
}): string {
  const { prs, pulse } = input
  if (prs.length === 0 && !pulse) return ''
  const sections = input.sections?.length ? input.sections : DEFAULT_SECTIONS
  const grouped = groupPullRequests(prs, sections, input.maxPerSection ?? 8)
  const parts: string[] = []

  if (input.since && prs.length > 0) {
    parts.push(`Merged since ${input.since.toISOString().slice(0, 10)}${input.repo ? ` in \`${input.repo}\`` : ''}.`)
  }

  for (const bucket of grouped) {
    const lines = bucket.items.map((pr) => `• [#${pr.number}](${pr.url}) ${truncate(pr.title, 120)} — ${pr.author}`)
    if (bucket.total > bucket.items.length) lines.push(`_and ${bucket.total - bucket.items.length} more…_`)
    parts.push(`**${bucket.section.name}**\n${lines.join('\n')}`)
  }

  const contributors = contributorList(prs)
  if (contributors.length > 0) {
    const shown = contributors
      .slice(0, 20)
      .map((name) => `@${name}`)
      .join(', ')
    parts.push(`Thanks to ${shown}.`)
  }

  if (pulse) parts.push(formatPulse(pulse))

  if (prs.length === 0) parts.push('No merged pull requests in this window.')
  return truncate(parts.join('\n\n'), 1900)
}

export function digestExternalId(digest: DigestConfig, since: Date): string {
  return `digest:${digest.id}:${since.toISOString()}`
}

/** Bullet summary of recently delivered items. */
export function buildDigest(items: { title: string; summary: string; url?: string }[], maxItems = 8): string {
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

export class DigestService {
  constructor(
    private readonly digests: DigestConfig[],
    private readonly store: Store,
    private readonly queue: Queue,
    private readonly log: { info(message: string): void; warn(message: string): void },
    private readonly options: {
      botUrl?: string
      botToken?: string
      githubToken?: string
      alerts?: AlertConfig
      fetchImpl?: typeof fetch
    } = {},
  ) {}

  digestById(id?: string): DigestConfig | undefined {
    if (!id) return this.digests[0]
    return this.digests.find((digest) => digest.id === id)
  }

  private async fetchCommunityPulse(days: number): Promise<CommunityPulse | undefined> {
    if (!this.options.botUrl || !this.options.botToken) return undefined
    const fetchImpl = this.options.fetchImpl ?? fetch
    try {
      const url = new URL('/pulse', this.options.botUrl)
      url.searchParams.set('days', String(Math.max(1, Math.round(days))))
      const response = await fetchImpl(url, {
        headers: { authorization: `Bearer ${this.options.botToken}`, 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) return undefined
      const data = (await response.json()) as Record<string, unknown>
      return {
        windowDays: Number(data.windowDays ?? days),
        joins: Number(data.joins ?? 0),
        helpPosts: Number(data.helpPosts ?? 0),
        helpSolved: Number(data.helpSolved ?? 0),
        suggestions: Number(data.suggestions ?? 0),
        suggestionStatuses:
          data.suggestionStatuses && typeof data.suggestionStatuses === 'object'
            ? (data.suggestionStatuses as Record<string, number>)
            : {},
        warnings: Number(data.warnings ?? 0),
        openReports: Number(data.openReports ?? 0),
      }
    } catch {
      return undefined
    }
  }

  private async fetchMergedPulls(digest: DigestConfig, since: Date): Promise<PullRequestSummary[]> {
    if (!digest.repo) return []
    const fetchImpl = this.options.fetchImpl ?? fetch
    const query = `repo:${digest.repo} is:pr is:merged merged:>=${since.toISOString().slice(0, 10)}`
    const url = `https://api.github.com/search/issues?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=100`
    const response = await fetchImpl(url, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': USER_AGENT,
        ...(this.options.githubToken ? { authorization: `Bearer ${this.options.githubToken}` } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) throw new Error(`GitHub search: HTTP ${response.status}`)
    const data = (await response.json()) as {
      items?: {
        number: number
        title: string
        html_url: string
        user?: { login?: string } | null
        labels?: { name: string }[]
        pull_request?: { merged_at?: string | null }
      }[]
    }
    const ignored = new Set((digest.ignoredActors ?? []).map((actor) => actor.toLowerCase()))
    return (data.items ?? [])
      .map((item) => ({
        number: item.number,
        title: item.title,
        url: item.html_url,
        author: item.user?.login ?? 'unknown',
        labels: (item.labels ?? []).map((label) => label.name),
        mergedAt: item.pull_request?.merged_at ?? undefined,
      }))
      .filter(
        (pull) =>
          pull.author === 'unknown' || (!/\[bot\]$/i.test(pull.author) && !ignored.has(pull.author.toLowerCase())),
      )
  }

  /** Builds a digest body without posting. Used by previews and tests. */
  async render(
    digest: DigestConfig,
    options: { days?: number; now?: Date } = {},
  ): Promise<{ summary: string; count: number; since: Date }> {
    const now = options.now ?? new Date()
    const windowHours = options.days ? options.days * 24 : digest.windowHours
    const since = new Date(now.getTime() - windowHours * 3_600_000)

    if (digest.mode === 'merged-pulls') {
      const prs = await this.fetchMergedPulls(digest, since)
      const pulse = digest.includeCommunityPulse ? await this.fetchCommunityPulse(windowHours / 24) : undefined
      return {
        summary: buildMergedDigestMarkdown({
          prs,
          sections: digest.sections,
          maxPerSection: digest.maxPerSection,
          pulse,
          repo: digest.repo,
          since,
        }),
        count: prs.length,
        since,
      }
    }

    const allowed = digest.sources ? new Set(digest.sources) : undefined
    const items = this.store
      .recentSent(since.toISOString(), 50)
      .filter((item) => item.source !== 'digest' && (!allowed || allowed.has(item.source)))
    let summary = buildDigest(items, digest.maxItems ?? 8)
    const pulse = digest.includeCommunityPulse ? await this.fetchCommunityPulse(windowHours / 24) : undefined
    if (pulse) summary = truncate(`${summary}\n\n${formatPulse(pulse)}`.trim(), 1900)
    return { summary, count: items.length, since }
  }

  private key(digest: DigestConfig, field: string): string {
    return `digest.${digest.id}.${field}`
  }

  private recordSuccess(digest: DigestConfig, attemptAt: Date, lastAt: Date, slotKey?: string, slotAt?: Date): void {
    this.store.set(this.key(digest, 'lastSuccessAt'), attemptAt.toISOString())
    this.store.set(this.key(digest, 'lastAt'), lastAt.toISOString())
    this.store.set(this.key(digest, 'consecutiveFailures'), '0')
    this.store.delete(this.key(digest, 'lastError'))
    if (slotKey) this.store.set(this.key(digest, 'lastSlot'), slotKey)
    if (slotAt) this.store.set(this.key(digest, 'lastSlotAt'), slotAt.toISOString())
    const anyFailing = this.digests.some(
      (entry) => Number(this.store.get(this.key(entry, 'consecutiveFailures')) ?? '0') > 0,
    )
    if (!anyFailing) this.store.set('alerts.failures.digest', '0')
  }

  private recordFailure(digest: DigestConfig, attemptAt: Date, message: string): void {
    const consecutive = Number(this.store.get(this.key(digest, 'consecutiveFailures')) ?? '0') + 1
    this.store.set(this.key(digest, 'consecutiveFailures'), String(consecutive))
    this.store.set(this.key(digest, 'lastError'), message.slice(0, 500))
    this.store.set(this.key(digest, 'lastErrorAt'), attemptAt.toISOString())
    this.store.set('alerts.failures.digest', String(consecutive))

    const alerts = this.options.alerts
    if (!alerts?.channelKey) return
    if (consecutive < (alerts.afterFailures ?? 3)) return
    const last = this.store.get('alerts.lastAt.digest')
    const cooldownMs = (alerts.cooldownSeconds ?? 3600) * 1000
    if (last && attemptAt.getTime() - Date.parse(last) < cooldownMs) return
    this.store.set('alerts.lastAt.digest', attemptAt.toISOString())
    this.queue.enqueue(
      {
        source: 'ops',
        externalId: `ops:alert:digest:${digest.id}:${attemptAt.toISOString()}`,
        title: 'Sources are failing (digest)',
        summary: `${consecutive} consecutive digest failure(s) for ${digest.id}. Last error: ${message.slice(0, 300)}`,
        channelKey: alerts.channelKey,
        kind: 'announcement',
      },
      attemptAt,
    )
  }

  async post(
    digest: DigestConfig,
    options: { days?: number; now?: Date; slotKey?: string; slotAt?: Date; attemptAt?: Date } = {},
  ): Promise<{ posted: boolean; count: number; summary: string; since: Date }> {
    const now = options.now ?? new Date()
    const attemptAt = options.attemptAt ?? options.now ?? new Date()
    this.store.set(this.key(digest, 'lastAttemptAt'), attemptAt.toISOString())
    if (!digest.cron && options.slotKey && options.slotAt && !this.store.get(this.key(digest, 'anchorAt'))) {
      this.store.set(this.key(digest, 'anchorAt'), options.slotAt.toISOString())
    }
    const manualInterval = !digest.cron && !options.slotKey
    try {
      const { summary, count, since } = await this.render(digest, { ...options, now })
      const slotKey = options.slotKey ?? (manualInterval ? intervalSlotKey(digest, 0) : undefined)
      const slotAt = manualInterval ? now : (options.slotAt ?? options.now)
      if (manualInterval) this.store.set(this.key(digest, 'anchorAt'), now.toISOString())

      // A pulse makes the summary non-empty even when nothing shipped. Posting an
      // empty digest is noise, and on a fresh install it happens on the first tick.
      if (count === 0 || !summary.trim()) {
        this.recordSuccess(digest, attemptAt, now, slotKey, slotAt)
        return { posted: false, count, summary, since }
      }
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
      this.recordSuccess(digest, attemptAt, now, slotKey, slotAt)
      return { posted: result.queued, count, summary, since }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.recordFailure(digest, attemptAt, message)
      throw error
    }
  }

  private readonly cronCache = new Map<string, ParsedCron>()

  private cron(digest: DigestConfig): ParsedCron {
    const expression = digest.cron ?? ''
    let parsed = this.cronCache.get(expression)
    if (!parsed) {
      parsed = parseCron(expression)
      this.cronCache.set(expression, parsed)
    }
    return parsed
  }

  private dueSlot(digest: DigestConfig, now: Date): { slotKey: string; slotAt: Date } | null {
    const catchUpMinutes = Math.max(0, digest.catchUpMinutes ?? 60)
    if (digest.cron) {
      const timezone = digest.timezone ?? 'UTC'
      const parsed = this.cron(digest)
      const nowMinuteMs = Math.floor(now.getTime() / 60_000) * 60_000
      const matches = (at: Date) => cronMatches(at, parsed, timezone)
      let slotAt: Date | undefined
      if (catchUpMinutes === 0) {
        if (matches(now)) slotAt = new Date(nowMinuteMs)
      } else {
        for (let offset = 0; offset <= catchUpMinutes; offset += 1) {
          const candidate = new Date(nowMinuteMs - offset * 60_000)
          if (matches(candidate)) {
            slotAt = candidate
            break
          }
        }
      }
      if (!slotAt) return null
      const slotKey = `cron:${digest.id}:${timezone}:${localSlotKey(slotAt, timezone)}`
      if (this.store.get(this.key(digest, 'lastSlot')) === slotKey) return null
      return { slotKey, slotAt }
    }

    const intervalMs = digest.intervalHours * 3_600_000
    let anchorRaw = this.store.get(this.key(digest, 'anchorAt'))
    if (!anchorRaw) {
      const previous =
        this.store.get(this.key(digest, 'lastSuccessAt')) ??
        this.store.get(this.key(digest, 'lastAt')) ??
        this.store.get(this.key(digest, 'lastAttemptAt'))
      if (previous && Number.isFinite(Date.parse(previous))) {
        anchorRaw = new Date(Date.parse(previous)).toISOString()
        this.store.set(this.key(digest, 'anchorAt'), anchorRaw)
      }
    }
    if (!anchorRaw) {
      return { slotKey: intervalSlotKey(digest, 0), slotAt: now }
    }
    const anchorMs = Date.parse(anchorRaw)
    if (!Number.isFinite(anchorMs) || now.getTime() < anchorMs) return null
    const index = Math.floor((now.getTime() - anchorMs) / intervalMs)
    const slotAt = new Date(anchorMs + index * intervalMs)
    const slotKey = intervalSlotKey(digest, index)
    const lastSlot = this.store.get(this.key(digest, 'lastSlot'))
    if (lastSlot === slotKey) return null
    const lastAt = this.store.get(this.key(digest, 'lastAt'))
    if (!lastSlot && lastAt && Date.parse(lastAt) >= slotAt.getTime()) return null
    // Ticks are minute-based, so allow at least one minute of jitter even when
    // catch-up is disabled. Longer downtime is bounded by catchUpMinutes.
    const graceMs = Math.max(catchUpMinutes * 60_000, 60_000)
    if (now.getTime() - slotAt.getTime() > graceMs) return null
    return { slotKey, slotAt }
  }

  async runDue(now = new Date()): Promise<number> {
    let queued = 0
    for (const digest of this.digests) {
      const slot = this.dueSlot(digest, now)
      if (!slot) continue
      try {
        const result = await this.post(digest, {
          now: slot.slotAt,
          attemptAt: now,
          slotKey: slot.slotKey,
          slotAt: slot.slotAt,
        })
        if (result.posted) {
          queued += 1
          this.log.info(`Digest ${digest.id}: queued ${result.count} item(s)`)
        } else if (result.count === 0 || !result.summary.trim()) {
          this.log.info(`Digest ${digest.id}: no items in the window`)
        } else {
          this.log.warn(`Digest ${digest.id}: duplicate for this window`)
        }
      } catch (error) {
        this.log.warn(`Digest ${digest.id} failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return queued
  }

  status(): Record<string, DigestStatus> {
    return digestStatusFor(this.digests, this.store)
  }
}
