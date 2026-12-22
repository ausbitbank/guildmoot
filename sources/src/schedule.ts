/**
 * Restricted cron scheduling for digests.
 *
 * Five fields: minute hour day-of-month month day-of-week. Supported syntax:
 * `*`, a number, a list `a,b`, a range `a-b`, and a step (a range followed by
 * slash and a count). Names (`MON`), `L`, `W`, and `#` are rejected on purpose:
 * the common weekly digest does not need them, and a smaller parser is one less
 * failure mode.
 */

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'day-of-week', min: 0, max: 7 },
] as const

export interface ParsedCron {
  minute: Set<number>
  hour: Set<number>
  dayOfMonth: Set<number>
  month: Set<number>
  dayOfWeek: Set<number>
  dayOfMonthStar: boolean
  dayOfWeekStar: boolean
}

function parseField(text: string, min: number, max: number, field: string): Set<number> {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    if (!part) throw new Error(`${field}: empty item in "${text}"`)
    const [range, stepText] = part.split('/')
    if (range === undefined || range === '') throw new Error(`${field}: empty item in "${text}"`)
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step < 1 || step > max) throw new Error(`${field}: step must be 1-${max}`)
    let start: number
    let end: number
    if (range === '*') {
      start = min
      end = max
    } else if (range.includes('-')) {
      const [fromText, toText] = range.split('-')
      start = Number(fromText)
      end = Number(toText)
    } else {
      start = Number(range)
      end = stepText === undefined ? start : max
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
      throw new Error(`${field}: "${part}" is outside ${min}-${max}`)
    }
    for (let value = start; value <= end; value += step) values.add(value)
  }
  if (values.size === 0) throw new Error(`${field}: no values`)
  return values
}

export function validateCron(expression: string): string | undefined {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return `cron must have five fields, got ${fields.length}`
  for (const [index, field] of FIELDS.entries()) {
    try {
      parseField(fields[index]!, field.min, field.max, field.name)
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  return undefined
}

export function parseCron(expression: string): ParsedCron {
  const problem = validateCron(expression)
  if (problem) throw new Error(problem)
  const fields = expression.trim().split(/\s+/)
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [string, string, string, string, string]
  const parsedDayOfWeek = parseField(dayOfWeek, 0, 7, 'day-of-week')
  if (parsedDayOfWeek.has(7)) {
    parsedDayOfWeek.delete(7)
    parsedDayOfWeek.add(0)
  }
  return {
    minute: parseField(minute, 0, 59, 'minute'),
    hour: parseField(hour, 0, 23, 'hour'),
    dayOfMonth: parseField(dayOfMonth, 1, 31, 'day-of-month'),
    month: parseField(month, 1, 12, 'month'),
    dayOfWeek: parsedDayOfWeek,
    dayOfMonthStar: dayOfMonth === '*',
    dayOfWeekStar: dayOfWeek === '*',
  }
}

export function validateTimezone(timezone: string): string | undefined {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
    return undefined
  } catch {
    return `unknown timezone "${timezone}"`
  }
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

/** Wall-clock parts for a timezone, so DST is handled by the platform. */
export function clockParts(
  date: Date,
  timezone = 'UTC',
): { minute: number; hour: number; dayOfMonth: number; month: number; dayOfWeek: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour12: false,
    weekday: 'short',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(date)
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return {
    minute: Number(value('minute')),
    hour: Number(value('hour')) % 24,
    dayOfMonth: Number(value('day')),
    month: Number(value('month')),
    dayOfWeek: WEEKDAYS[value('weekday')] ?? 0,
  }
}

export function cronMatches(date: Date, cron: ParsedCron, timezone = 'UTC'): boolean {
  const parts = clockParts(date, timezone)
  if (!cron.minute.has(parts.minute) || !cron.hour.has(parts.hour) || !cron.month.has(parts.month)) return false
  const domMatch = cron.dayOfMonth.has(parts.dayOfMonth)
  const dowMatch = cron.dayOfWeek.has(parts.dayOfWeek)
  if (cron.dayOfMonthStar && cron.dayOfWeekStar) return true
  if (cron.dayOfMonthStar) return dowMatch
  if (cron.dayOfWeekStar) return domMatch
  // Vixie cron: when both day fields are restricted, either may match.
  return domMatch || dowMatch
}

/** Stable per-minute key, used to avoid firing twice inside one minute. */
export function minuteKey(date: Date): number {
  return Math.floor(date.getTime() / 60_000)
}

/**
 * Wall-clock key for a timezone. Repeated DST fall-back wall times map to the
 * same key, so a cron digest cannot fire twice in the repeated hour.
 */
export function localSlotKey(date: Date, timezone = 'UTC'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date)
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return `${value('year')}-${value('month')}-${value('day')}T${value('hour')}:${value('minute')}`
}
