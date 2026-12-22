import { truncate } from '../format'
import { getJson } from '../http-json'
import type { Store } from '../store'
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

export function mapRecoveryRun(source: GithubCiSource, run: WorkflowRun): Announcement {
  const workflow = run.name ?? 'workflow'
  const branch = run.head_branch ?? source.branch
  const title = truncate(`CI recovered: ${workflow}${branch ? ` on ${branch}` : ''}`, 250)
  return {
    source: source.id,
    externalId: `ci:recover:${run.id}`,
    title,
    summary: `${workflow} succeeded at commit ${run.head_sha.slice(0, 7)} after a failure.`,
    url: run.html_url,
    kind: 'announcement',
    channelKey: source.channelKey,
    thread: source.thread,
    roleKey: source.roleKey,
    publishedAt: run.updated_at ?? run.created_at,
  }
}

function runTimestamp(run: WorkflowRun): number {
  const parsed = Date.parse(run.updated_at ?? run.created_at)
  return Number.isFinite(parsed) ? parsed : 0
}

function newerRun(left: WorkflowRun, right: WorkflowRun | undefined): boolean {
  if (!right) return true
  const diff = runTimestamp(left) - runTimestamp(right)
  return diff > 0 || (diff === 0 && left.id > right.id)
}

function ciFailureKey(sourceId: string, workflow: string, branch: string): string {
  return `ci.failed.${sourceId}.${encodeURIComponent(workflow)}.${encodeURIComponent(branch)}`
}

interface PendingFailure {
  runId: number
  updatedAt: string
}

class RecoveryTracker {
  private readonly pending = new Map<string, WorkflowRun | null>()
  private readonly recovered: WorkflowRun[] = []

  constructor(
    private readonly source: GithubCiSource,
    private readonly store: Store,
  ) {}

  private key(run: WorkflowRun): string {
    const workflow = run.name ?? 'workflow'
    const branch = run.head_branch ?? this.source.branch ?? ''
    return ciFailureKey(this.source.id, workflow, branch)
  }

  private pendingRun(key: string): WorkflowRun | null {
    if (this.pending.has(key)) return this.pending.get(key) ?? null
    const raw = this.store.get(key)
    if (!raw) {
      this.pending.set(key, null)
      return null
    }
    try {
      const data = JSON.parse(raw) as PendingFailure
      if (typeof data.runId === 'number' && typeof data.updatedAt === 'string') {
        const run = { id: data.runId, updated_at: data.updatedAt } as WorkflowRun
        this.pending.set(key, run)
        return run
      }
    } catch {
      // A corrupt marker is treated as no pending failure.
    }
    this.pending.set(key, null)
    return null
  }

  private clear(key: string): void {
    this.store.delete(key)
    this.pending.delete(key)
  }

  private mark(key: string, run: WorkflowRun): void {
    const payload: PendingFailure = { runId: run.id, updatedAt: run.updated_at ?? run.created_at }
    this.store.set(key, JSON.stringify(payload))
    this.pending.set(key, run)
  }

  process(runs: WorkflowRun[]): WorkflowRun[] {
    const groups = new Map<string, WorkflowRun[]>()
    for (const run of runs) {
      if (run.status !== 'completed') continue
      if (run.conclusion !== 'success' && !isFailedRun(run)) continue
      const key = this.key(run)
      const list = groups.get(key)
      if (list) list.push(run)
      else groups.set(key, [run])
    }
    for (const [key, group] of groups) {
      const newestSuccess = group
        .filter((run) => run.conclusion === 'success')
        .sort((a, b) => (newerRun(a, b) ? -1 : 1))[0]
      const newestFailure = group.filter(isFailedRun).sort((a, b) => (newerRun(a, b) ? -1 : 1))[0]
      const pending = this.pendingRun(key)
      if (newestSuccess && (!newestFailure || newerRun(newestSuccess, newestFailure))) {
        if (pending && newerRun(newestSuccess, pending)) {
          this.recovered.push(newestSuccess)
          this.clear(key)
        }
        continue
      }
      if (newestFailure && (!pending || newerRun(newestFailure, pending))) {
        this.mark(key, newestFailure)
      }
    }
    return this.recovered
  }
}

export async function fetchGithubCi(
  source: GithubCiSource,
  options: {
    token?: string
    fetchImpl?: typeof fetch
    env?: Record<string, string | undefined>
    store?: Store
    baseline?: boolean
  } = {},
): Promise<Announcement[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const token = source.tokenEnv ? options.env?.[source.tokenEnv] : options.token
  const branch = source.branch
  const params = new URLSearchParams({ per_page: '20' })
  if (branch) params.set('branch', branch)
  const url = `https://api.github.com/repos/${source.repo}/actions/runs?${params.toString()}`
  const data = await getJson<{ workflow_runs?: WorkflowRun[] }>(url, token, fetchImpl)
  const runs = Array.isArray(data.workflow_runs) ? data.workflow_runs : []
  const failures = runs.filter(isFailedRun).map((run) => mapFailedRun(source, run))
  if (!source.notifyRecovery || !options.store || options.baseline) return failures
  const tracker = new RecoveryTracker(source, options.store)
  const recovered = tracker.process(runs).map((run) => mapRecoveryRun(source, run))
  return [...failures, ...recovered]
}
