import type { LoadedPreset } from './preset'

/**
 * `/issue` escalation. Thread content leaves Discord for GitHub, so this module
 * is deliberately conservative: it only runs for repositories the preset
 * allow-lists, redacts key-shaped strings, and caps the transcript.
 */

export interface IssueRepo {
  name: string
  value: string
}

export interface TranscriptMessage {
  authorName: string
  content: string
  createdAt: string
  url?: string
  attachments?: string[]
}

const DEFAULT_REDACTIONS: RegExp[] = [
  // WIF private keys (Hive, Bitcoin).
  /\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b/g,
  // 0x-prefixed and bare 64-character hex secrets.
  /\b0x[0-9a-fA-F]{64}\b/g,
  /\b[0-9a-fA-F]{64}\b/g,
]

/** Compiles `ISSUE_REDACT_PATTERNS` (newline or comma separated) with the defaults. */
export function redactionPatterns(extra?: string): RegExp[] {
  const patterns = [...DEFAULT_REDACTIONS]
  if (extra) {
    for (const raw of extra.split(/[\n,]/)) {
      const source = raw.trim()
      if (!source) continue
      try {
        patterns.push(new RegExp(source, 'g'))
      } catch {
        // Ignore an invalid operator-supplied pattern rather than failing.
      }
    }
  }
  return patterns
}

export function redact(text: string, patterns: RegExp[] = DEFAULT_REDACTIONS): string {
  let output = text
  for (const pattern of patterns) {
    output = output.replace(pattern, '[redacted]')
  }
  return output
}

/** Reads the preset's allowed repositories, falling back to a single repo. */
export function issueRepos(preset: LoadedPreset['preset'], fallback?: string): IssueRepo[] {
  const configured = preset.integrations?.github?.issueRepos ?? []
  if (configured.length > 0) return configured
  if (fallback && /^[\w.-]+\/[\w.-]+$/.test(fallback)) {
    return [{ name: fallback, value: fallback }]
  }
  return []
}

export function issueLabels(preset: LoadedPreset['preset'], suggestion = false): string[] {
  const labels = [...(preset.integrations?.github?.issueLabels ?? [])]
  if (suggestion && !labels.some((label) => label.toLowerCase() === 'enhancement')) {
    labels.push('enhancement')
  }
  return labels
}

export interface IssueDraft {
  title: string
  summary: string
  steps?: string
  repo: string
}

export function buildIssueBody(
  draft: IssueDraft,
  messages: TranscriptMessage[],
  options: { patterns?: RegExp[]; maxMessages?: number; maxChars?: number } = {},
): string {
  const patterns = options.patterns ?? DEFAULT_REDACTIONS
  const maxMessages = options.maxMessages ?? 100
  const maxChars = options.maxChars ?? 20_000
  const parts: string[] = []

  parts.push(redact(draft.summary.trim(), patterns))
  if (draft.steps?.trim()) {
    parts.push('### Steps to reproduce\n\n' + redact(draft.steps.trim(), patterns))
  }
  parts.push(`_Reported from Discord by a member of the community._`)

  const transcript = messages
    .slice(-maxMessages)
    .map((message) => {
      const when = message.createdAt
      const author = redact(message.authorName, patterns)
      const body = redact(message.content.trim() || '(no text)', patterns)
      const links: string[] = []
      if (message.url) links.push(message.url)
      for (const attachment of message.attachments ?? []) links.push(attachment)
      const suffix = links.length > 0 ? `\n  ${links.join(' ')}` : ''
      return `**${author}** · ${when}\n${body}${suffix}`
    })
    .join('\n\n')

  if (transcript) {
    parts.push(`<details><summary>Thread transcript</summary>\n\n${transcript}\n\n</details>`)
  }

  return parts.join('\n\n').slice(0, maxChars)
}

/** A prefilled GitHub "new issue" URL for the no-token fallback. */
export function issueDraftUrl(repo: string, title: string, body: string, labels: string[] = []): string {
  const url = new URL(`https://github.com/${repo}/issues/new`)
  url.searchParams.set('title', title.slice(0, 250))
  url.searchParams.set('body', body.slice(0, 8_000))
  if (labels.length > 0) url.searchParams.set('labels', labels.join(','))
  return url.toString()
}
