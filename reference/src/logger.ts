export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const order: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

export function isLogLevel(value: string): value is LogLevel {
  return value === 'debug' || value === 'info' || value === 'warn' || value === 'error'
}

export class Logger {
  constructor(private readonly level: LogLevel = 'info') {}

  private write(level: LogLevel, message: string, extra?: unknown): void {
    if (order[level] < order[this.level]) return
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`
    if (extra === undefined) console.log(line)
    else console.log(line, extra)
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
