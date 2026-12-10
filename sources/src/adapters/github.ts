import { firstLine, truncate } from '../format'
import type { Announcement, GithubSource } from '../types'

interface GhRelease {
  id: number
  tag_name: string
  name: string | null
  body: string | null
  html_url: string
  published_at: string | null
  draft: boolean
  prerelease: boolean
}

interface GhCommit {
  sha: string
  html_url: string
  commit: { message: string; author: { name: string; date: string } | null }
  author: { login: string } | null
}

interface GhIssue {
  id: number
  number: number
  title: string
  body: string | null
  html_url: string
  state: string
  user: { login: string } | null
  labels: { name: string }[]
  created_at: string
  updated_at: string
  pull_request?: unknown
}

interface GhPull {
  id: number
  number: number
  title: string
  body: string | null
  html_url: string
  state: string
  merged_at: string | null
  user: { login: string } | null
  labels: { name: string }[]
  created_at: string
  updated_at: string
}

function labelsMatch(source: GithubSource, labels: { name: string }[]): boolean {
  if (!source.labels?.length) return true
  const wanted = new Set(source.labels.map((label) => label.toLowerCase()))
  return labels.some((label) => wanted.has(label.name.toLowerCase()))
}

/** GitHub App and bot accounts end in `[bot]`; they are usually noise in a feed. */
function isBotLogin(login: string | undefined): boolean {
  return Boolean(login && /\[bot\]$/i.test(login))
}

/** Bot accounts plus the per-source ignore list, matched case-insensitively. */
function isIgnoredActor(source: GithubSource, login: string | undefined): boolean {
  if (isBotLogin(login)) return true
  if (!login) return false
  return Boolean(source.ignoredActors?.some((actor) => actor.toLowerCase() === login.toLowerCase()))
}

function common(source: GithubSource) {
  return {
    source: source.id,
    kind: source.kind,
    channelKey: source.channelKey,
    thread: source.thread,
    roleKey: source.roleKey,
  }
}

export function mapRelease(source: GithubSource, release: GhRelease): Announcement | null {
  if (release.draft) return null
  const title = release.name?.trim() || release.tag_name
  const summary = release.body?.trim() || `Release ${release.tag_name}`
  return {
    ...common(source),
    externalId: `release:${release.id}`,
    title: truncate(title, 250),
    summary: truncate(summary, 1800),
    url: release.html_url,
    publishedAt: release.published_at ?? undefined,
  }
}

export function mapCommit(source: GithubSource, commit: GhCommit): Announcement {
  const message = commit.commit.message ?? ''
  const body = message.split(/\r?\n/).slice(1).join('\n').trim()
  const author = commit.author?.login ?? commit.commit.author?.name ?? 'unknown'
  return {
    ...common(source),
    externalId: `commit:${commit.sha}`,
    title: firstLine(message, 200) || commit.sha.slice(0, 7),
    summary: truncate(body || `Commit ${commit.sha.slice(0, 7)} by ${author}`, 1800),
    url: commit.html_url,
    publishedAt: commit.commit.author?.date,
  }
}

/** The newest commit announced by the previous grouped post for a branch. */
export interface CommitCursor {
  sha: string
  date?: string
}

/**
 * Keeping only commits newer than the cursor avoids repeating lines from the
 * previous post. Commits arrive newest first, so everything before the cursor
 * SHA is new. A rewritten or force-pushed branch no longer contains the cursor,
 * and a missing cursor means a first run: both fall back to the full group so a
 * poll posts instead of going silent.
 */
function commitsAfterCursor(commits: GhCommit[], cursor?: CommitCursor | null): GhCommit[] {
  if (!cursor?.sha) return commits
  const index = commits.findIndex((commit) => commit.sha === cursor.sha)
  if (index === -1) return commits
  return commits.slice(0, index)
}

/**
 * Groups a poll's commits into one post per branch. Only commits newer than the
 * stored cursor are shown, so a poll with no new commits is skipped and a poll
 * with new work posts once instead of once per commit.
 */
export function groupCommits(
  source: GithubSource,
  commits: GhCommit[],
  cursor?: CommitCursor | null,
): Announcement | null {
  const usable = commits.filter((commit) => !isIgnoredActor(source, commit.author?.login))
  const fresh = commitsAfterCursor(usable, cursor)
  if (fresh.length === 0) return null
  const branch = source.branch ?? 'main'
  const newest = fresh[0]!
  const shown = fresh.slice(0, 10)
  const lines = shown.map((commit) => {
    const author = commit.author?.login ?? commit.commit.author?.name ?? 'unknown'
    return `[\`${commit.sha.slice(0, 7)}\`](${commit.html_url}) ${firstLine(commit.commit.message ?? '', 100)} — ${author}`
  })
  if (fresh.length > shown.length) lines.push(`_and ${fresh.length - shown.length} more…_`)
  return {
    ...common(source),
    externalId: `commits:${branch}:${newest.sha}`,
    title: truncate(`${branch}: ${fresh.length} commit${fresh.length === 1 ? '' : 's'}`, 250),
    summary: truncate(lines.join('\n'), 1800),
    url: `https://github.com/${source.repo}/commits/${encodeURIComponent(branch)}`,
    publishedAt: newest.commit.author?.date,
  }
}

export function mapIssue(source: GithubSource, issue: GhIssue): Announcement | null {
  if (issue.pull_request) return null
  if (isIgnoredActor(source, issue.user?.login)) return null
  if (!labelsMatch(source, issue.labels)) return null
  const labels = issue.labels.map((label) => label.name).join(', ')
  const summary = [issue.body?.trim(), `State: ${issue.state}${labels ? ` · Labels: ${labels}` : ''}`]
    .filter(Boolean)
    .join('\n\n')
  return {
    ...common(source),
    externalId: `issue:${issue.number}`,
    title: truncate(`#${issue.number} ${issue.title}`, 250),
    summary: truncate(summary, 1800),
    url: issue.html_url,
    publishedAt: issue.updated_at,
  }
}

export function mapPull(source: GithubSource, pull: GhPull): Announcement | null {
  if (isIgnoredActor(source, pull.user?.login)) return null
  if (!labelsMatch(source, pull.labels)) return null
  const state = pull.merged_at ? 'merged' : pull.state
  const labels = pull.labels.map((label) => label.name).join(', ')
  const summary = [pull.body?.trim(), `State: ${state}${labels ? ` · Labels: ${labels}` : ''}`]
    .filter(Boolean)
    .join('\n\n')
  return {
    ...common(source),
    externalId: `pull:${pull.number}`,
    title: truncate(`#${pull.number} ${pull.title}`, 250),
    summary: truncate(summary, 1800),
    url: pull.html_url,
    publishedAt: pull.updated_at,
  }
}

async function getJson<T>(url: string, token: string | undefined, fetchImpl: typeof fetch): Promise<T> {
  const response = await fetchImpl(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'guildmoot-sources/0.1',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`GitHub ${url}: HTTP ${response.status}`)
  return (await response.json()) as T
}

export async function fetchGithub(
  source: GithubSource,
  options: {
    token?: string
    fetchImpl?: typeof fetch
    env?: Record<string, string | undefined>
    commitCursor?: CommitCursor
  } = {},
): Promise<Announcement[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const token = source.tokenEnv ? options.env?.[source.tokenEnv] : options.token
  const limit = source.limit ?? 10
  const repo = source.repo
  const base = 'https://api.github.com'
  const out: Announcement[] = []

  if (source.events.includes('release')) {
    const releases = await getJson<GhRelease[]>(`${base}/repos/${repo}/releases?per_page=${limit}`, token, fetchImpl)
    for (const release of releases) {
      const item = mapRelease(source, release)
      if (item) out.push(item)
    }
  }

  if (source.events.includes('commit')) {
    const branch = source.branch ?? 'main'
    const commits = await getJson<GhCommit[]>(
      `${base}/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${limit}`,
      token,
      fetchImpl,
    )
    if (source.groupCommits === false) {
      for (const commit of commits) {
        if (!isIgnoredActor(source, commit.author?.login)) out.push(mapCommit(source, commit))
      }
    } else {
      const grouped = groupCommits(source, commits, options.commitCursor)
      if (grouped) out.push(grouped)
    }
  }

  if (source.events.includes('issue')) {
    const issues = await getJson<GhIssue[]>(
      `${base}/repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=${limit}`,
      token,
      fetchImpl,
    )
    for (const issue of issues) {
      const item = mapIssue(source, issue)
      if (item) out.push(item)
    }
  }

  if (source.events.includes('pull')) {
    const pulls = await getJson<GhPull[]>(
      `${base}/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${limit}`,
      token,
      fetchImpl,
    )
    for (const pull of pulls) {
      const item = mapPull(source, pull)
      if (item) out.push(item)
    }
  }

  return out
}
