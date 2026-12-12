import { UserError } from './errors'

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value
  if (max <= 1) return '…'.slice(0, max)
  return `${value.slice(0, max - 1)}…`
}

/**
 * Replace `#channel-name` with a real Discord channel mention when the preset
 * manages a channel with that name. Existing mentions and headings are left
 * alone.
 */
export function linkChannels(content: string, channelsByName: Map<string, string>): string {
  return content.replace(
    /(^|[^<\w/])#((?:[^\x00-\x7F]+-)?[a-z0-9][a-z0-9-]*)/g,
    (match, prefix: string, name: string) => {
      const id = channelsByName.get(name)
      return id ? `${prefix}<#${id}>` : match
    },
  )
}

export function titleFromMarkdown(content: string, fallback: string): string {
  const heading = content.match(/^#\s+(.+)$/m)
  if (heading?.[1]) return truncate(heading[1].trim(), 90)
  return truncate(fallback, 90)
}

export function placeholdersIn(content: string): string[] {
  return [...new Set([...content.matchAll(/\[([A-Z0-9][A-Z0-9 /_-]{1,40})\]/g)].map((match) => match[1]))]
}

export function parseDuration(value: string): number {
  const match = /^(\d+)\s*(m|h|d)$/i.exec(value.trim())
  if (!match) throw new UserError(`Invalid duration "${value}" (use 10m, 1h, or 1d)`)
  const amount = Number.parseInt(match[1]!, 10)
  const unit = match[2]!.toLowerCase()
  const seconds = unit === 'm' ? amount * 60 : unit === 'h' ? amount * 3600 : amount * 86400
  if (seconds < 60 || seconds > 28 * 86400) throw new UserError('Duration must be between 1 minute and 28 days')
  return seconds * 1000
}
