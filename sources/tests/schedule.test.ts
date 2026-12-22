import { describe, expect, test } from 'bun:test'
import {
  clockParts,
  cronMatches,
  localSlotKey,
  minuteKey,
  parseCron,
  validateCron,
  validateTimezone,
} from '../src/schedule'

describe('cron validation', () => {
  test('accepts the common weekly form', () => {
    expect(validateCron('0 9 * * 1')).toBeUndefined()
    expect(validateCron('*/15 8-18 * * 1-5')).toBeUndefined()
    expect(validateCron('30 6 1,15 * *')).toBeUndefined()
  })

  test('rejects wrong field counts and unsupported syntax', () => {
    expect(validateCron('0 9 * *')).toMatch(/five fields/)
    expect(validateCron('0 9 * * MON')).toMatch(/outside/)
    expect(validateCron('60 9 * * 1')).toMatch(/outside/)
    expect(validateCron('0 9 * * 8')).toMatch(/outside/)
    expect(validateCron('0 9 * * */0')).toMatch(/step/)
  })
})

describe('cron matching', () => {
  test('matches Monday 09:00 UTC and rejects neighbouring minutes and days', () => {
    const cron = parseCron('0 9 * * 1')
    expect(cronMatches(new Date('2026-01-05T09:00:00Z'), cron)).toBe(true)
    expect(cronMatches(new Date('2026-01-05T09:01:00Z'), cron)).toBe(false)
    expect(cronMatches(new Date('2026-01-06T09:00:00Z'), cron)).toBe(false)
  })

  test('follows the zone across DST', () => {
    const cron = parseCron('0 9 * * 1')
    // Berlin is UTC+1 in January and UTC+2 in July.
    expect(cronMatches(new Date('2026-01-05T08:00:00Z'), cron, 'Europe/Berlin')).toBe(true)
    expect(cronMatches(new Date('2026-07-06T07:00:00Z'), cron, 'Europe/Berlin')).toBe(true)
    expect(cronMatches(new Date('2026-07-06T08:00:00Z'), cron, 'Europe/Berlin')).toBe(false)
  })

  test('treats a restricted day-of-month and day-of-week as either', () => {
    const cron = parseCron('0 0 1 * 1')
    expect(cronMatches(new Date('2026-02-01T00:00:00Z'), cron)).toBe(true) // first of the month
    expect(cronMatches(new Date('2026-01-05T00:00:00Z'), cron)).toBe(true) // a Monday
    expect(cronMatches(new Date('2026-01-06T00:00:00Z'), cron)).toBe(false)
  })

  test('accepts steps', () => {
    const cron = parseCron('*/15 * * * *')
    expect(cronMatches(new Date('2026-01-05T10:15:00Z'), cron)).toBe(true)
    expect(cronMatches(new Date('2026-01-05T10:16:00Z'), cron)).toBe(false)
  })
})

describe('timezone helpers', () => {
  test('reads wall-clock parts', () => {
    const parts = clockParts(new Date('2026-01-05T08:00:00Z'), 'Europe/Berlin')
    expect(parts).toMatchObject({ hour: 9, minute: 0, dayOfWeek: 1 })
  })

  test('rejects unknown zones', () => {
    expect(validateTimezone('Europe/Berlin')).toBeUndefined()
    expect(validateTimezone('Mars/Olympus')).toMatch(/unknown timezone/)
  })

  test('minuteKey is stable for one minute', () => {
    expect(minuteKey(new Date('2026-01-05T09:00:01Z'))).toBe(minuteKey(new Date('2026-01-05T09:00:59Z')))
    expect(minuteKey(new Date('2026-01-05T09:00:59Z'))).not.toBe(minuteKey(new Date('2026-01-05T09:01:00Z')))
  })

  test('localSlotKey collapses the repeated fall-back hour across DST', () => {
    const first = new Date('2026-11-01T05:30:00Z') // 01:30 EDT
    const second = new Date('2026-11-01T06:30:00Z') // 01:30 EST
    expect(localSlotKey(first, 'America/New_York')).toBe('2026-11-01T01:30')
    expect(localSlotKey(second, 'America/New_York')).toBe('2026-11-01T01:30')
    expect(localSlotKey(new Date('2026-11-02T06:30:00Z'), 'America/New_York')).toBe('2026-11-02T01:30')
  })
})
