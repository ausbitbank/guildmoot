/**
 * Parses the optional `copy.faq` markdown into short answers. The copy is a
 * plain document with `## Question` headings: everything until the next heading
 * is the answer. Keeping it in markdown means a human can edit it without
 * touching code, and `/faq` is only registered when the file exists.
 */

export interface FaqEntry {
  /** Stable id derived from the heading, used as the select-menu value. */
  id: string
  question: string
  answer: string
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

export function parseFaq(markdown: string): FaqEntry[] {
  const entries: FaqEntry[] = []
  const seen = new Set<string>()
  let question: string | undefined
  let body: string[] = []

  const flush = () => {
    const answer = body.join('\n').trim()
    if (!question || !answer) return
    let id = slug(question) || `q${entries.length + 1}`
    let suffix = 2
    while (seen.has(id)) id = `${slug(question) || 'question'}-${suffix++}`
    seen.add(id)
    entries.push({ id, question: question.trim(), answer })
  }

  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      flush()
      question = heading[1]!
      body = []
      continue
    }
    if (question) body.push(line)
  }
  flush()
  return entries
}

export function faqChoices(entries: FaqEntry[], limit = 25) {
  return entries.slice(0, limit).map((entry) => ({
    label: entry.question.slice(0, 100),
    value: entry.id,
  }))
}
