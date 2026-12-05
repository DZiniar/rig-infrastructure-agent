import { describe, expect, it } from 'vitest'
import { STATUS_LABEL, compactNumber, relativeTime } from './types'

describe('relativeTime', () => {
  const now = Date.now()

  it('formats recent timestamps in plain English', () => {
    expect(relativeTime(now - 5_000)).toBe('just now')
    expect(relativeTime(now - 5 * 60_000)).toBe('5m ago')
    expect(relativeTime(now - 3 * 60 * 60_000)).toBe('3h ago')
    expect(relativeTime(now - 2 * 24 * 60 * 60_000)).toBe('2d ago')
  })

  it('rounds to the nearest unit', () => {
    expect(relativeTime(now - 89_000)).toBe('1m ago')
    expect(relativeTime(now - 90 * 60_000)).toBe('2h ago')
  })
})

describe('compactNumber', () => {
  it('shortens large values for the dashboard', () => {
    expect(compactNumber(999)).toBe('999')
    expect(compactNumber(1_250)).toBe('1.3K')
    expect(compactNumber(2_500_000)).toBe('2.5M')
  })
})

describe('STATUS_LABEL', () => {
  it('covers every chat status', () => {
    expect(STATUS_LABEL).toEqual({
      planning: 'Planning the run',
      thinking: 'Thinking',
      executing: 'Writing the answer',
      done: 'Done',
    })
  })
})
