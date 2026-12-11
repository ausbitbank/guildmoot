import type { Queue } from './queue'
import type { Store } from './store'
import type { DigestConfig, DigestSection } from './types'
import { cronMatches, minuteKey, parseCron, type ParsedCron } from './schedule'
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

  async post(
    digest: DigestConfig,
    options: { days?: number; now?: Date } = {},
  ): Promise<{ posted: boolean; count: number; summary: string; since: Date }> {
    const now = options.now ?? new Date()
    const { summary, count, since } = await this.render(digest, options)
    // A pulse makes the summary non-empty even when nothing shipped. Posting an
    // empty digest is noise, and on a fresh install it happens on the first tick.
    if (count === 0 || !summary.trim()) {
      this.store.set(`digest.${digest.id}.lastAt`, now.toISOString())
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
    if (result.queued) this.store.set(`digest.${digest.id}.lastAt`, now.toISOString())
    return { posted: result.queued, count, summary, since }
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

  async runDue(now = new Date()): Promise<number> {
    let queued = 0
    for (const digest of this.digests) {
      const last = this.store.get(`digest.${digest.id}.lastAt`)
      if (digest.cron) {
        if (!cronMatches(now, this.cron(digest), digest.timezone)) continue
        // The scheduler ticks every minute; never fire twice in the same one.
        if (last && minuteKey(new Date(last)) === minuteKey(now)) continue
      } else if (last && now.getTime() - Date.parse(last) < digest.intervalHours * 3_600_000) {
        continue
      }

      try {
        const result = await this.post(digest, { now })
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
}
