import type { Store } from './store'
import type { Announcement } from './types'

/**
 * Commit-linked deploy notifications. The first successful notify for a repo
 * records a baseline; later ones link a compare view against it.
 */

export interface DeployInput {
  status?: string
  repo?: string
  commit?: string
  previous?: string
  message?: string
  channelKey?: string
  roleKey?: string
  thread?: boolean
}

const REPO = /^[\w.-]+\/[\w.-]+$/

export function buildDeployAnnouncement(
  input: DeployInput,
  store: Store,
  defaults: { repo?: string; channelKey?: string } = {},
): Announcement | null {
  const repo =
    input.repo && REPO.test(input.repo)
      ? input.repo
      : defaults.repo && REPO.test(defaults.repo)
        ? defaults.repo
        : undefined
  if (!repo) return null
  const commit = input.commit?.trim() || undefined
  if (!commit) return null

  const success = (input.status ?? 'success') === 'success'
  const baselineKey = `deploy.lastCommit:${repo}`
  const previous = input.previous?.trim() || store.get(baselineKey) || undefined
  const commitUrl = `https://github.com/${repo}/commit/${commit}`
  const compareUrl =
    previous && previous !== commit ? `https://github.com/${repo}/compare/${previous}...${commit}` : undefined

  const lines = [
    input.message?.trim() || `${success ? 'Deployed' : 'Deploy failed'} \`${commit.slice(0, 7)}\` to production.`,
    `Commit: ${commitUrl}`,
  ]
  if (compareUrl) lines.push(`Changes since \`${previous!.slice(0, 7)}\`: ${compareUrl}`)

  if (success) store.set(baselineKey, commit)

  return {
    source: 'deploy',
    externalId: `deploy:${repo}:${commit}`,
    title: `${success ? 'Deployed' : 'Deploy failed'}: ${repo}@${commit.slice(0, 7)}`,
    summary: lines.join('\n'),
    url: commitUrl,
    kind: success ? 'release' : 'announcement',
    channelKey: input.channelKey ?? defaults.channelKey,
    roleKey: input.roleKey,
    thread: input.thread,
    publishedAt: new Date().toISOString(),
  }
}
