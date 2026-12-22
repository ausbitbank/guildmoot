export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogFormat = 'text' | 'json'

const order: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const SECRET_KEY = /(authorization|cookie|passw|secret|token|api[_-]?key|webhook)/i
const SECRET_VALUE = /(Bearer\s+)\S+/gi
const WEBHOOK_VALUE = /https:\/\/discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/g

export function isLogLevel(value: string): value is LogLevel {
  return value === 'debug' || value === 'info' || value === 'warn' || value === 'error'
}

export function isLogFormat(value: string): value is LogFormat {
  return value === 'text' || value === 'json'
}

function redactString(value: string): string {
  return value.replace(WEBHOOK_VALUE, '[redacted-webhook]').replace(SECRET_VALUE, '$1[redacted]').slice(0, 4000)
}

/** Deep-copy structured fields while removing obvious credentials and capping size. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]'
  if (typeof value === 'string') return redactString(value)
  if (value === null || typeof value !== 'object') return value
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message) }
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1))
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = SECRET_KEY.test(key) ? '[redacted]' : redact(item, depth + 1)
  }
  return result
}

export class Logger {
  constructor(
    private readonly level: LogLevel = 'info',
    private readonly format: LogFormat = 'text',
  ) {}

  private write(level: LogLevel, message: string, extra?: unknown): void {
    if (order[level] < order[this.level]) return
    const time = new Date().toISOString()
    if (this.format === 'json') {
      const fields =
        extra && typeof extra === 'object' && !Array.isArray(extra) && !(extra instanceof Error)
          ? (redact(extra) as Record<string, unknown>)
          : extra === undefined
            ? {}
            : { extra: redact(extra) }
      console.log(JSON.stringify({ ...fields, time, level, msg: redactString(message) }))
      return
    }
    const line = `${time} ${level.toUpperCase().padEnd(5)} ${redactString(message)}`
    if (extra === undefined) console.log(line)
    else console.log(line, redact(extra))
  }

  debug(message: string, extra?: unknown): void {
    this.write('debug', message, extra)
  }

  info(message: string, extra?: unknown): void {
    this.write('info', message, extra)
  }

  warn(message: string, extra?: unknown): void {
    this.write('warn', message, extra)
  }

  error(message: string, extra?: unknown): void {
    this.write('error', message, extra)
  }
}
