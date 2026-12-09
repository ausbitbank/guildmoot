export function truncate(value: string, max: number): string {
  if (value.length <= max) return value
  if (max <= 1) return '…'.slice(0, max)
  return `${value.slice(0, max - 1)}…`
}

export function decodeEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    mdash: '—',
    ndash: '–',
    hellip: '…',
  }
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (match, name: string) => named[name.toLowerCase()] ?? match)
}

export function stripHtml(value: string): string {
  return decodeEntities(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' '),
  ).trim()
}

export function firstLine(value: string, max = 200): string {
  const line = value.split(/\r?\n/).find((item) => item.trim()) ?? ''
  return truncate(stripHtml(line), max)
}

export function absoluteUrl(value: string, base?: string): string | undefined {
  try {
    return new URL(value, base).toString()
  } catch {
    return undefined
  }
}
