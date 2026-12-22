/**
 * Creates a GitHub issue on behalf of the bot's `/issue` command. Write access
 * lives only in the sources service; the bot never holds an Issues token.
 */

import { USER_AGENT } from './http-json'
import type { Store } from './store'

export interface IssueRequest {
  repo: string
  title: string
  body: string
  labels?: string[]
  externalId?: string
}

export interface IssueResult {
  ok: boolean
  status?: number
  number?: number
  url?: string
  error?: string
}

export interface IssueHttpResult extends IssueResult {
  reused?: boolean
  conflict?: 'pending' | 'stale-pending'
  forceNewRequired?: boolean
  httpStatus?: number
}

/** A pending ledger row older than this may be retried with forceNew. */
export const ISSUE_PENDING_STALE_MS = 5 * 60_000

const REPO = /^[\w.-]+\/[\w.-]+$/

export function allowedRepos(value: string | undefined): Set<string> | undefined {
  if (!value) return undefined
  const repos = value
    .split(',')
    .map((repo) => repo.trim())
    .filter((repo) => REPO.test(repo))
  return repos.length > 0 ? new Set(repos) : undefined
}

export function validateIssueRequest(input: IssueRequest, allow?: Set<string>): string | undefined {
  if (!REPO.test(input.repo)) return 'repo must look like owner/name'
  if (allow && !allow.has(input.repo)) return `repo "${input.repo}" is not allowed`
  if (!input.title.trim() || input.title.length > 250) return 'title must be 1-250 characters'
  if (!input.body.trim()) return 'body is required'
  if (input.body.length > 60_000) return 'body is too large'
  if (input.labels && (!Array.isArray(input.labels) || input.labels.some((label) => label.length > 50))) {
    return 'labels must be short strings'
  }
  return undefined
}

export async function createIssue(
  input: IssueRequest,
  options: { token?: string; allow?: Set<string>; fetchImpl?: typeof fetch },
): Promise<IssueResult> {
  const problem = validateIssueRequest(input, options.allow)
  if (problem) return { ok: false, error: problem }
  if (!options.token) return { ok: false, error: 'GITHUB_ISSUE_TOKEN is not set' }
  const fetchImpl = options.fetchImpl ?? fetch
  try {
    const response = await fetchImpl(`https://api.github.com/repos/${input.repo}/issues`, {
      method: 'POST',
      headers: {
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
        authorization: `Bearer ${options.token}`,
      },
      body: JSON.stringify({
        title: input.title,
        body: input.body,
        ...(input.labels?.length ? { labels: input.labels } : {}),
      }),
      signal: AbortSignal.timeout(20_000),
    })
    const text = await response.text().catch(() => '')
    let data: Record<string, unknown> = {}
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    } catch {
      // keep the raw text for the error message
    }
    if (!response.ok) {
      const message = typeof data.message === 'string' ? data.message : text.slice(0, 200)
      return {
        ok: false,
        status: response.status,
        error: `GitHub: HTTP ${response.status}${message ? ` ${message}` : ''}`,
      }
    }
    return {
      ok: true,
      status: response.status,
      number: typeof data.number === 'number' ? data.number : undefined,
      url: typeof data.html_url === 'string' ? data.html_url : undefined,
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Idempotent /issue entry point backed by the (repo, external_id) ledger.
 * Succeeded rows are replayed without touching GitHub; a fresh pending row
 * conflicts, while a stale one requires an explicit forceNew retry.
 */
export async function createIssueIdempotent(
  input: IssueRequest,
  options: {
    store: Store
    token?: string
    allow?: Set<string>
    fetchImpl?: typeof fetch
    forceNew?: boolean
    staleMs?: number
    now?: Date
  },
): Promise<IssueHttpResult> {
  const problem = validateIssueRequest(input, options.allow)
  if (problem) return { ok: false, error: problem, httpStatus: 400 }

  const externalId = input.externalId?.trim()
  if (!externalId) {
    const result = await createIssue(input, options)
    return { ...result, reused: false, httpStatus: result.ok ? 201 : 400 }
  }

  const claim = options.store.claimIssueRequest({
    repo: input.repo,
    externalId,
    now: options.now,
    staleMs: options.staleMs ?? ISSUE_PENDING_STALE_MS,
    forceNew: options.forceNew === true,
  })

  if (claim.outcome === 'reused') {
    return {
      ok: true,
      status: claim.record.responseStatus,
      number: claim.record.number,
      url: claim.record.url,
      reused: true,
      httpStatus: 200,
    }
  }
  if (claim.outcome === 'fresh-pending') {
    return {
      ok: false,
      status: 409,
      error: 'issue request is already pending for this external id',
      conflict: 'pending',
      httpStatus: 409,
    }
  }
  if (claim.outcome === 'stale-pending') {
    return {
      ok: false,
      status: 409,
      error: 'issue request is stale pending; retry with forceNew',
      conflict: 'stale-pending',
      forceNewRequired: true,
      httpStatus: 409,
    }
  }

  try {
    const result = await createIssue({ ...input, externalId }, options)
    options.store.finishIssueRequest(input.repo, externalId, result, options.now)
    return { ...result, reused: false, httpStatus: result.ok ? 201 : 400 }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const failed: IssueResult = { ok: false, error: message }
    options.store.finishIssueRequest(input.repo, externalId, failed, options.now)
    return { ...failed, reused: false, httpStatus: 500 }
  }
}
