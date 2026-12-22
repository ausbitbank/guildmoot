import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Client, Guild } from 'discord.js'
import type { AnnouncementService } from './announce'
import type { Config } from './config'
import type { Logger } from './logger'
import type { LoadedPreset } from './preset'
import type { Store } from './store'

export interface ScheduleEntry {
  name: string
  everyHours?: number
  cron?: string
  timezone: string
  channelKey: string
  title?: string
  summary?: string
  copyFile?: string
  roleKey?: string
  thread?: boolean
}

export interface CronSpec {
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  domWild: boolean
  dowWild: boolean
}

export interface ScheduleOccurrence {
  entry: ScheduleEntry
  externalId: string
  dueAt: Date
}

export interface ScheduleContext {
  client: Client
  config: Config
  loaded: LoadedPreset
  store: Store
  log: Logger
  announcements: AnnouncementService
}

export interface ScheduleLoadResult {
  entries: ScheduleEntry[]
  problems: string[]
  path: string
}

export function schedulePath(loaded: LoadedPreset): string {
  const base = loaded.path ? dirname(loaded.path) : loaded.dir
  return resolve(base, 'schedule.json')
}

function parseField(raw: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>()
  for (const part of raw.split(',')) {
    if (!part) return null
    const stepMatch = /^\*\/(\d+)$/.exec(part)
    if (stepMatch) {
      const step = Number.parseInt(stepMatch[1]!, 10)
      if (!Number.isInteger(step) || step < 1 || step > max - min + 1) return null
      for (let value = min; value <= max; value += step) out.add(value)
      continue
    }
    if (part === '*') {
      for (let value = min; value <= max; value += 1) out.add(value)
      continue
    }
    const rangeMatch = /^(\d+)-(\d+)$/.exec(part)
    if (rangeMatch) {
      const from = Number.parseInt(rangeMatch[1]!, 10)
      const to = Number.parseInt(rangeMatch[2]!, 10)
      if (from < min || to > max || from > to) return null
      for (let value = from; value <= to; value += 1) out.add(value)
      continue
    }
    if (/^\d+$/.test(part)) {
      const value = Number.parseInt(part, 10)
      if (value < min || value > max) return null
      out.add(value)
      continue
    }
    return null
  }
  return out.size > 0 ? out : null
}

/** Parse a restricted five-field numeric cron expression. Returns null when invalid. */
export function parseCron(expression: string): CronSpec | null {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const [minuteRaw, hourRaw, domRaw, monthRaw, dowRaw] = fields as [string, string, string, string, string]
  const minute = parseField(minuteRaw, 0, 59)
  const hour = parseField(hourRaw, 0, 23)
  const dom = parseField(domRaw, 1, 31)
  const month = parseField(monthRaw, 1, 12)
  const dow = parseField(dowRaw, 0, 6)
  if (!minute || !hour || !dom || !month || !dow) return null
  return {
    minute,
    hour,
    dom,
    month,
    dow,
    domWild: domRaw === '*',
    dowWild: dowRaw === '*',
  }
}

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  dow: number
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date())
    return true
  } catch {
    return false
  }
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  })
  const values: Record<string, string> = {}
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') values[part.type] = part.value
  }
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    dow: WEEKDAYS[values.weekday ?? 'Sun'] ?? 0,
  }
}

export function cronMatches(spec: CronSpec, parts: ZonedParts): boolean {
  if (!spec.minute.has(parts.minute) || !spec.hour.has(parts.hour) || !spec.month.has(parts.month)) return false
  const domMatch = spec.dom.has(parts.day)
  const dowMatch = spec.dow.has(parts.dow)
  if (spec.domWild && spec.dowWild) return true
  if (spec.domWild) return dowMatch
  if (spec.dowWild) return domMatch
  return domMatch || dowMatch
}

export function nextCronOccurrence(cron: string, timeZone: string, after: Date): Date | null {
  const spec = parseCron(cron)
  if (!spec) return null
  let stamp = Math.floor(after.getTime() / 60_000) * 60_000
  if (stamp <= after.getTime()) stamp += 60_000
  const limit = stamp + 366 * 24 * 60 * 60_000
  for (; stamp <= limit; stamp += 60_000) {
    const candidate = new Date(stamp)
    if (cronMatches(spec, zonedParts(candidate, timeZone))) return candidate
  }
  return null
}

function resolveContent(
  entry: Pick<ScheduleEntry, 'name' | 'title' | 'summary' | 'copyFile'>,
  loaded: LoadedPreset,
): { title: string; summary: string } | null {
  let title = entry.title?.trim() ?? ''
  let summary = entry.summary?.trim() ?? ''
  if (entry.copyFile) {
    let text = loaded.copy.get(entry.copyFile)
    if (text === undefined || !text.trim()) {
      const relative = loaded.preset?.copy?.[entry.copyFile] ?? entry.copyFile
      if (loaded.dir) {
        const file = resolve(loaded.dir, relative)
        if (existsSync(file)) {
          try {
            text = readFileSync(file, 'utf8')
          } catch {
            text = undefined
          }
        }
      }
    }
    if (text?.trim()) {
      const lines = text.replace(/\r\n/g, '\n').split('\n')
      const heading = /^#\s+(.+?)\s*$/.exec(lines[0] ?? '')
      if (heading) {
        title = title || heading[1]!.trim()
        summary = summary || lines.slice(1).join('\n').trim()
      } else {
        title = title || entry.name
        summary = summary || text.trim()
      }
    }
  }
  if (!title) title = entry.name
  if (!summary) return null
  return { title: title.slice(0, 250), summary: summary.slice(0, 2000) }
}

function validCopyKey(key: string, loaded: LoadedPreset): boolean {
  if (loaded.copy.has(key) && (loaded.copy.get(key) ?? '').trim()) return true
  const relative = loaded.preset?.copy?.[key] ?? key
  if (!loaded.dir) return false
  const file = resolve(loaded.dir, relative)
  return existsSync(file)
}

export function validateScheduleEntry(
  raw: unknown,
  loaded: LoadedPreset,
  index: number,
): { entry?: ScheduleEntry; problems: string[] } {
  const problems: string[] = []
  const label = `schedule entry #${index + 1}`
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { problems: [`${label} must be an object`] }
  }
  const input = raw as Record<string, unknown>
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) problems.push(`${label}: name is required`)
  else if (name.length > 100) problems.push(`${label}: name must be 100 characters or fewer`)

  const hasEvery = input.everyHours !== undefined
  const hasCron = input.cron !== undefined
  if (hasEvery === hasCron) {
    problems.push(`${label}: provide exactly one of everyHours or cron`)
  }
  let everyHours: number | undefined
  if (hasEvery) {
    if (typeof input.everyHours !== 'number' || !Number.isFinite(input.everyHours)) {
      problems.push(`${label}: everyHours must be a positive number`)
    } else if (input.everyHours <= 0 || input.everyHours > 24 * 365) {
      problems.push(`${label}: everyHours must be between 0 and ${24 * 365}`)
    } else {
      everyHours = input.everyHours
    }
  }
  let cron: string | undefined
  if (hasCron) {
    if (typeof input.cron !== 'string' || !parseCron(input.cron)) {
      problems.push(`${label}: cron must be a restricted five-field numeric expression`)
    } else {
      cron = input.cron.trim()
    }
  }

  const timezone = typeof input.timezone === 'string' ? input.timezone.trim() : ''
  if (!timezone) problems.push(`${label}: timezone is required`)
  else if (!isValidTimeZone(timezone)) problems.push(`${label}: timezone "${timezone}" is not a valid IANA time zone`)

  const channelKey = typeof input.channelKey === 'string' ? input.channelKey.trim() : ''
  if (!channelKey) problems.push(`${label}: channelKey is required`)
  else if (!/^[a-z0-9-]+$/.test(channelKey))
    problems.push(`${label}: channelKey must use lowercase letters, digits and dashes`)

  const title = typeof input.title === 'string' ? input.title.trim() : undefined
  const summary = typeof input.summary === 'string' ? input.summary.trim() : undefined
  const copyFile = typeof input.copyFile === 'string' ? input.copyFile.trim() : undefined
  if (!((title && summary) || copyFile)) {
    problems.push(`${label}: provide title and summary, or copyFile`)
  }
  if (copyFile && !validCopyKey(copyFile, loaded)) {
    problems.push(`${label}: copyFile "${copyFile}" was not found`)
  }
  if (title && title.length > 250) problems.push(`${label}: title must be 250 characters or fewer`)
  if (summary && summary.length > 2000) problems.push(`${label}: summary must be 2000 characters or fewer`)

  const roleKey = typeof input.roleKey === 'string' ? input.roleKey.trim() : undefined
  if (input.roleKey !== undefined && (!roleKey || !/^[a-z0-9-]+$/.test(roleKey))) {
    problems.push(`${label}: roleKey must use lowercase letters, digits and dashes`)
  }
  if (input.thread !== undefined && typeof input.thread !== 'boolean') {
    problems.push(`${label}: thread must be true or false`)
  }

  if (problems.length > 0) return { problems }
  return {
    entry: {
      name,
      everyHours,
      cron,
      timezone,
      channelKey,
      title,
      summary,
      copyFile,
      roleKey,
      thread: input.thread === true,
    },
    problems,
  }
}

export function loadScheduleFile(path: string, loaded: LoadedPreset, log?: Logger): ScheduleLoadResult {
  if (!existsSync(path)) return { entries: [], problems: [], path }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    const problem = `schedule.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    log?.warn(problem)
    return { entries: [], problems: [problem], path }
  }
  const rawEntries = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown }).entries)
      ? (parsed as { entries: unknown[] }).entries
      : null
  if (!rawEntries) {
    const problem = 'schedule.json must be an array or an object with an entries array'
    log?.warn(problem)
    return { entries: [], problems: [problem], path }
  }
  const entries: ScheduleEntry[] = []
  const problems: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < rawEntries.length; index += 1) {
    const result = validateScheduleEntry(rawEntries[index], loaded, index)
    if (result.problems.length > 0) {
      problems.push(...result.problems)
      for (const problem of result.problems) log?.warn(`Ignoring ${problem}`)
      continue
    }
    const entry = result.entry!
    if (seen.has(entry.name)) {
      const problem = `schedule entry #${index + 1}: duplicate name "${entry.name}"`
      problems.push(problem)
      log?.warn(`Ignoring ${problem}`)
      continue
    }
    seen.add(entry.name)
    entries.push(entry)
  }
  return { entries, problems, path }
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function dueOccurrence(entry: ScheduleEntry, nowMs = Date.now()): ScheduleOccurrence | null {
  if (entry.everyHours !== undefined) {
    const period = entry.everyHours * 3_600_000
    if (period <= 0) return null
    const bucket = Math.floor(nowMs / period) * period
    const dueAt = new Date(bucket)
    return { entry, dueAt, externalId: `${entry.name}:${dueAt.toISOString()}` }
  }
  if (entry.cron) {
    const spec = parseCron(entry.cron)
    if (!spec) return null
    const now = new Date(nowMs)
    const parts = zonedParts(now, entry.timezone)
    if (!cronMatches(spec, parts)) return null
    const dueAt = new Date(Math.floor(nowMs / 60_000) * 60_000)
    const local = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`
    return { entry, dueAt, externalId: `${entry.name}:${entry.timezone}:${local}` }
  }
  return null
}

export function nextOccurrence(entry: ScheduleEntry, afterMs = Date.now()): Date | null {
  if (entry.everyHours !== undefined) {
    const period = entry.everyHours * 3_600_000
    if (period <= 0) return null
    return new Date((Math.floor(afterMs / period) + 1) * period)
  }
  if (entry.cron) return nextCronOccurrence(entry.cron, entry.timezone, new Date(afterMs))
  return null
}

export async function runSchedule(
  ctx: ScheduleContext,
  entries: ScheduleEntry[],
  nowMs = Date.now(),
): Promise<{ posted: number; skipped: number }> {
  let posted = 0
  let skipped = 0
  if (entries.length === 0) return { posted, skipped }
  const guild =
    ctx.client.guilds.cache.get(ctx.config.guildId) ??
    (await ctx.client.guilds.fetch(ctx.config.guildId).catch(() => null))
  if (!guild) return { posted, skipped }
  for (const entry of entries) {
    const due = dueOccurrence(entry, nowMs)
    if (!due) continue
    const content = resolveContent(entry, ctx.loaded)
    if (!content) {
      ctx.log.warn(`Scheduled post "${entry.name}" has no summary content; skipping`)
      continue
    }
    try {
      const result = await ctx.announcements.post(guild as Guild, {
        title: content.title,
        summary: content.summary,
        kind: 'announcement',
        channelKey: entry.channelKey,
        roleKey: entry.roleKey,
        thread: entry.thread,
        source: 'schedule',
        externalId: due.externalId,
      })
      if (result.skipped) skipped += 1
      else posted += 1
    } catch (error) {
      ctx.log.warn(`Scheduled post "${entry.name}" failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { posted, skipped }
}

export function previewSchedule(entries: ScheduleEntry[], loaded: LoadedPreset, nowMs = Date.now()): string[] {
  return entries.map((entry) => {
    const next = nextOccurrence(entry, nowMs)
    const content = resolveContent(entry, loaded)
    const when = next ? next.toISOString() : 'no upcoming occurrence'
    return `${entry.name} → #${entry.channelKey} at ${when}${content ? '' : ' (missing content)'}`
  })
}
