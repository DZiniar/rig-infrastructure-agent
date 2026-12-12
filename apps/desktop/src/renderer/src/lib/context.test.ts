import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONTEXT_WINDOW,
  HISTORY_LIMIT,
  contextTokens,
  contextUsage,
  conversationHistory,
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

describe('conversationHistory', () => {
  it('sends only the newest turns before the first compaction', () => {
    const messages = Array.from({ length: HISTORY_LIMIT + 5 }, (_, index) => ({
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `turn ${index}`,
    }))
    const history = conversationHistory(messages)
    expect(history).toHaveLength(HISTORY_LIMIT)
    expect(history[0]?.content).toBe('turn 5')
    expect(history.at(-1)?.content).toBe(`turn ${HISTORY_LIMIT + 4}`)
  })

  it('drops everything before the newest compaction exchange', () => {
    const history = conversationHistory([
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer' },
      { role: 'user', content: 'Summarize the conversation so far.', compact: true },
      { role: 'assistant', content: '## Conversation so far', compact: true },
      { role: 'user', content: 'new question' },
      { role: 'assistant', content: 'new answer' },
    ])
    expect(history).toEqual([
      { role: 'user', content: 'Summarize the conversation so far.' },
      { role: 'assistant', content: '## Conversation so far' },
      { role: 'user', content: 'new question' },
      { role: 'assistant', content: 'new answer' },
    ])
  })

  it('keeps the old thread when a compaction produced no briefing', () => {
    const history = conversationHistory([
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer' },
      {
        role: 'user',
        content: 'Summarize the conversation so far.',
        compact: true,
      },
      { role: 'assistant', content: '   ', compact: true },
      { role: 'user', content: 'new question' },
    ])
    expect(history.map((turn) => turn.content)).toEqual([
      'old question',
      'old answer',
      'Summarize the conversation so far.',
      'new question',
    ])
  })
})

describe('contextTokens after compaction', () => {
  it('ignores the compaction run, which measured the old thread', () => {
    expect(
      contextTokens([
        { role: 'user' as const },
        {
          role: 'assistant' as const,
          usage: { inputTokens: 90_000, outputTokens: 600 },
          compact: true,
        },
      ]),
    ).toBe(0)
  })

  it('reads the first answer after the briefing', () => {
    expect(
      contextTokens([
        { role: 'assistant' as const, usage: { inputTokens: 90_000, outputTokens: 0 } },
        { role: 'assistant' as const, compact: true },
        { role: 'user' as const },
        { role: 'assistant' as const, usage: { inputTokens: 2_000, outputTokens: 200 } },
      ]),
    ).toBe(2_200)
  })
})
