import { truncate } from '../format'
import type { Announcement, GithubCiSource } from '../types'

/**
 * Polls GitHub Actions runs for failed conclusions on the tracked branch. It
 * alerts; it never retries or cancels a run. The queue's baseline logic keeps a
 * first poll from replaying old failures.
 */

interface WorkflowRun {
  id: number
  name: string | null
  display_title?: string | null
  head_branch: string | null
  head_sha: string
  html_url: string
  status: string
  conclusion: string | null
  created_at: string
  updated_at: string
  actor?: { login: string } | null
  event?: string
}

const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'action_required', 'startup_failure'])

export function isFailedRun(run: WorkflowRun): boolean {
  return run.status === 'completed' && Boolean(run.conclusion) && FAILED_CONCLUSIONS.has(run.conclusion!)
}

export function mapFailedRun(source: GithubCiSource, run: WorkflowRun): Announcement {
  const workflow = run.name ?? 'workflow'
  const title = truncate(`CI failed: ${workflow}${run.head_branch ? ` on ${run.head_branch}` : ''}`, 250)
  const lines = [
    `${run.display_title ?? workflow} finished with **${run.conclusion}**.`,
    `Commit ${run.head_sha.slice(0, 7)}${run.actor?.login ? ` by ${run.actor.login}` : ''}.`,
  ]
  return {
    source: source.id,
    externalId: `ci:run:${run.id}`,
    title,
    summary: lines.join('\n'),
    url: run.html_url,
    kind: 'announcement',
    channelKey: source.channelKey,
    thread: source.thread,
    roleKey: source.roleKey,
    publishedAt: run.updated_at ?? run.created_at,
  }
}

async function getJson<T>(url: string, token: string | undefined, fetchImpl: typeof fetch): Promise<T> {
  const response = await fetchImpl(url, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'guildmoot-sources/0.9',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`GitHub ${url}: HTTP ${response.status}`)
  return (await response.json()) as T
}

export async function fetchGithubCi(
  source: GithubCiSource,
  options: { token?: string; fetchImpl?: typeof fetch; env?: Record<string, string | undefined> } = {},
): Promise<Announcement[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const token = source.tokenEnv ? options.env?.[source.tokenEnv] : options.token
  const branch = source.branch
  const params = new URLSearchParams({ per_page: '20' })
  if (branch) params.set('branch', branch)
  const url = `https://api.github.com/repos/${source.repo}/actions/runs?${params.toString()}`
  const data = await getJson<{ workflow_runs?: WorkflowRun[] }>(url, token, fetchImpl)
  const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : []
  return runs.filter(isFailedRun).map((run) => mapFailedRun(source, run))
}
