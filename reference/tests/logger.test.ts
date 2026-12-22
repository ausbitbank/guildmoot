import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { isLogFormat, Logger } from '../src/logger'

const spies: { mockRestore(): void }[] = []

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore()
})

function capture() {
  const lines: string[] = []
  const spy = spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
  })
  spies.push(spy)
  return lines
}

describe('logger', () => {
  test('writes one JSON object per line and redacts secrets', () => {
    const lines = capture()
    const log = new Logger('info', 'json')
    const webhook = ['https:', '', 'discord.com', 'api', 'webhooks', '123456', 'topsecret'].join('/')
    log.warn('http failed Bearer abcdefghijklmnop', {
      token: 'secret-token',
      nested: { authorization: 'Bearer nested-secret' },
      url: webhook,
      requestId: 'req-1',
    })
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0]!) as Record<string, unknown>
    expect(record).toMatchObject({ level: 'warn', requestId: 'req-1' })
    expect(record.msg).toBe('http failed Bearer [redacted]')
    expect(record.token).toBe('[redacted]')
    expect(record.nested).toEqual({ authorization: '[redacted]' })
    expect(record.url).toBe('[redacted-webhook]')
    expect(lines[0]).not.toContain('topsecret')
  })

  test('text format still redacts and respects level', () => {
    const lines = capture()
    const log = new Logger('warn', 'text')
    log.info('hidden')
    log.error('failed with secret-token', { secret: 'value' })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('ERROR')
    expect(lines[0]).not.toContain('value')
    expect(lines[0]).toContain('[redacted]')
  })

  test('format guard accepts only text and json', () => {
    expect(isLogFormat('json')).toBe(true)
    expect(isLogFormat('text')).toBe(true)
    expect(isLogFormat('pretty')).toBe(false)
  })
})
