import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonicalObjectKey, isIgnoredActor } from './actors'
import { firstLine, truncate } from './format'
import type { Announcement, GithubWebhookSource } from './types'

/**
 * GitHub webhook events (`push`, `pull_request`, `issues`, `release`). Payloads
 * are untrusted: verify the HMAC first, ignore bot senders, and map only the
 * fields we render. Delivery IDs dedupe retries.
 */

export function verifySignature(body: string, secret: string, signature: string | null): boolean {
  if (!signature) return false
  const expected = `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

interface PushPayload {
  ref?: string
  compare?: string
  commits?: { id: string; message: string; url: string; author?: { username?: string; name?: string } }[]
  sender?: { login?: string }
  repository?: { full_name?: string }
}

interface PullPayload {
  action?: string
  number?: number
  repository?: { full_name?: string }
  pull_request?: {
    number?: number
    title?: string
    body?: string | null
    html_url?: string
    merged?: boolean
    updated_at?: string
    user?: { login?: string }
  }
  sender?: { login?: string }
}

interface IssuePayload {
  action?: string
  repository?: { full_name?: string }
  issue?: {
    number?: number
    title?: string
    body?: string | null
    html_url?: string
    updated_at?: string
    user?: { login?: string }
  }
  sender?: { login?: string }
}

interface ReleasePayload {
  action?: string
  repository?: { full_name?: string }
  release?: {
    id?: number
    tag_name?: string
    name?: string | null
    body?: string | null
    html_url?: string
    published_at?: string | null
    draft?: boolean
    author?: { login?: string }
  }
  sender?: { login?: string }
}

function webhookFields(source: GithubWebhookSource) {
  return {
    kind: source.kind,
    channelKey: source.channelKey,
    thread: source.thread,
    roleKey: source.roleKey,
  }
}

export function mapPush(source: GithubWebhookSource, delivery: string, payload: PushPayload): Announcement[] {
  const commits = payload.commits ?? []
  if (commits.length === 0) return []
  const branch = (payload.ref ?? '').replace('refs/heads/', '') || 'unknown'
  const lines = commits.slice(0, 10).map((commit) => {
    const author = commit.author?.username ?? commit.author?.name ?? 'unknown'
    return `[\`${commit.id.slice(0, 7)}\`](${commit.url}) ${firstLine(commit.message, 100)} — ${author}`
  })
  return [
    {
      ...webhookFields(source),
      source: source.id,
      externalId: `webhook:${delivery}`,
      title: truncate(`${branch}: ${commits.length} commit${commits.length === 1 ? '' : 's'}`, 250),
      summary: lines.join('\n'),
      url: payload.compare,
      publishedAt: new Date().toISOString(),
    },
  ]
}

export function mapPull(source: GithubWebhookSource, delivery: string, payload: PullPayload): Announcement[] {
  const pr = payload.pull_request
  if (!pr?.number || !pr.html_url) return []
  if (payload.action !== 'opened' && payload.action !== 'closed') return []
  if (payload.action === 'closed' && !pr.merged) return []
  const state = pr.merged ? 'merged' : 'opened'
  const repo = source.repo ?? payload.repository?.full_name
  return [
    {
      ...webhookFields(source),
      source: source.id,
      externalId: `webhook:${delivery}`,
      dedupeKey: canonicalObjectKey('pull', repo, pr.number),
      title: truncate(`#${pr.number} ${pr.title ?? 'pull request'} (${state})`, 250),
      summary: truncate(pr.body?.trim() || `Pull request ${state} by ${pr.user?.login ?? 'unknown'}.`, 1800),
      url: pr.html_url,
      publishedAt: pr.updated_at,
    },
  ]
}

export function mapIssue(source: GithubWebhookSource, delivery: string, payload: IssuePayload): Announcement[] {
  const issue = payload.issue
  if (!issue?.number || !issue.html_url) return []
  if (payload.action !== 'opened') return []
  const repo = source.repo ?? payload.repository?.full_name
  return [
    {
      ...webhookFields(source),
      source: source.id,
      externalId: `webhook:${delivery}`,
      dedupeKey: canonicalObjectKey('issue', repo, issue.number),
      title: truncate(`#${issue.number} ${issue.title ?? 'issue'}`, 250),
      summary: truncate(issue.body?.trim() || `Issue opened by ${issue.user?.login ?? 'unknown'}.`, 1800),
      url: issue.html_url,
      publishedAt: issue.updated_at,
    },
  ]
}

export function mapReleaseEvent(
  source: GithubWebhookSource,
  delivery: string,
  payload: ReleasePayload,
): Announcement[] {
  const release = payload.release
  if (!release || release.draft || payload.action !== 'published') return []
  const repo = source.repo ?? payload.repository?.full_name
  return [
    {
      ...webhookFields(source),
      kind: source.kind ?? 'release',
      source: source.id,
      externalId: `webhook:${delivery}`,
      dedupeKey: canonicalObjectKey('release', repo, release.id),
      title: truncate(release.name?.trim() || release.tag_name || 'release', 250),
      summary: truncate(release.body?.trim() || `Release ${release.tag_name ?? ''}`.trim(), 1800),
      url: release.html_url,
      publishedAt: release.published_at ?? undefined,
    },
  ]
}

export interface WebhookResult {
  ignored: boolean
  reason?: string
  items: Announcement[]
}

/** Maps one verified event. Unknown event kinds are ignored with a reason. */
export function mapGithubWebhook(
  source: GithubWebhookSource,
  event: string,
  delivery: string,
  payload: unknown,
): WebhookResult {
  if (typeof payload !== 'object' || payload === null)
    return { ignored: true, reason: 'payload is not an object', items: [] }
  if (source.repo) {
    const repo = (payload as { repository?: { full_name?: string } }).repository?.full_name
    if (!repo || repo.toLowerCase() !== source.repo.toLowerCase()) {
      return {
        ignored: true,
        reason: `repo mismatch: expected ${source.repo}, got ${repo ?? 'unknown'}`,
        items: [],
      }
    }
  }
  const sender = (payload as { sender?: { login?: string } }).sender?.login
  if (isIgnoredActor(sender, source.ignoredActors)) return { ignored: true, reason: 'ignored sender', items: [] }

  const events = source.events ?? ['commit', 'pull', 'issue', 'release']
  switch (event) {
    case 'push':
      return events.includes('commit')
        ? { ignored: false, items: mapPush(source, delivery, payload as PushPayload) }
        : { ignored: true, reason: 'push is not enabled', items: [] }
    case 'pull_request':
      return events.includes('pull')
        ? { ignored: false, items: mapPull(source, delivery, payload as PullPayload) }
        : { ignored: true, reason: 'pull is not enabled', items: [] }
    case 'issues':
      return events.includes('issue')
        ? { ignored: false, items: mapIssue(source, delivery, payload as IssuePayload) }
        : { ignored: true, reason: 'issue is not enabled', items: [] }
    case 'release':
      return events.includes('release')
        ? { ignored: false, items: mapReleaseEvent(source, delivery, payload as ReleasePayload) }
        : { ignored: true, reason: 'release is not enabled', items: [] }
    default:
      return { ignored: true, reason: `unsupported event "${event}"`, items: [] }
  }
}
