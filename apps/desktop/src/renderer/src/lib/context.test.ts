import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONTEXT_WINDOW,
  contextTokens,
  contextUsage,
} from './context'

describe('contextUsage', () => {
  it('reports the share of the window with a tone', () => {
    expect(contextUsage(12_800, 128_000)).toMatchObject({
      used: 12_800,
      limit: 128_000,
      percent: 10,
      remaining: 115_200,
      level: 'ok',
    })
    expect(contextUsage(96_000, 128_000).level).toBe('warn')
    expect(contextUsage(120_000, 128_000).level).toBe('danger')
  })

  it('clamps a full or oversized window to 100 percent', () => {
    expect(contextUsage(160_000, 128_000)).toMatchObject({
      percent: 100,
      remaining: 0,
      level: 'danger',
    })
  })

  it('falls back to the default limit and an empty window', () => {
    expect(contextUsage(0).limit).toBe(DEFAULT_CONTEXT_WINDOW)
    expect(contextUsage(0, undefined)).toMatchObject({ percent: 0, level: 'ok' })
    expect(contextUsage(Number.NaN, 0).limit).toBe(DEFAULT_CONTEXT_WINDOW)
  })
})

describe('contextTokens', () => {
  it('reads the newest finished run', () => {
    const messages = [
      { role: 'assistant' as const, usage: { inputTokens: 900, outputTokens: 100 } },
      { role: 'user' as const },
      { role: 'assistant' as const, usage: { inputTokens: 1_400, outputTokens: 120 } },
    ]
    expect(contextTokens(messages)).toBe(1_520)
  })

  it('returns zero before the first answer', () => {
    expect(contextTokens([])).toBe(0)
    expect(contextTokens([{ role: 'user' }])).toBe(0)
  })
})
