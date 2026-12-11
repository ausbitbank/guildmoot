import { describe, expect, test } from 'bun:test'
import { formatUtc, isoSinceDays, isoSinceHours, isoSinceMinutes, nowIso } from '../src/util/time'

describe('time helpers', () => {
  test('formats an ISO timestamp for an embed', () => {
    expect(formatUtc('2026-12-11T09:30:00.000Z')).toBe('2026-12-11 09:30 UTC')
  })

  test('produces ISO strings in the past', () => {
    for (const value of [isoSinceMinutes(5), isoSinceHours(2), isoSinceDays(1), nowIso()]) {
      expect(Number.isFinite(Date.parse(value))).toBe(true)
    }
    expect(Date.parse(isoSinceDays(1))).toBeLessThan(Date.now())
  })
})
