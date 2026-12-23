import { describe, it, expect } from 'vitest'
import { isChristmasSeason } from '../lib/holidays.ts'

describe('isChristmasSeason', () => {
  it.each([
    ['Nov 30', new Date(2026, 10, 30, 23, 59), false],
    ['Dec 1', new Date(2026, 11, 1), true],
    ['the last minute of Dec 27', new Date(2026, 11, 27, 23, 59), true],
    ['Dec 28', new Date(2026, 11, 28), false],
    ['the next December', new Date(2027, 11, 24), true],
  ])('%s', (_label, date, expected) => {
    expect(isChristmasSeason(date)).toBe(expected)
  })
})
