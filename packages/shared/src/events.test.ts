import { describe, expect, it } from 'vitest'
import { parseChatEventChunk, parseChatEventLine } from './events'

describe('parseChatEventLine', () => {
  it('parses each known event type', () => {
    expect(parseChatEventLine('{"type":"text","delta":"hi"}')).toEqual({
      type: 'text',
      delta: 'hi',
    })
    expect(parseChatEventLine('{"type":"status","status":"planning"}')).toEqual({
      type: 'status',
      status: 'planning',
    })
    expect(parseChatEventLine('{"type":"done"}')).toEqual({ type: 'done' })
  })

  it('ignores empty lines, whitespace and unknown types', () => {
    expect(parseChatEventLine('')).toBeNull()
    expect(parseChatEventLine('   \t ')).toBeNull()
    expect(parseChatEventLine('{"type":"telemetry","x":1}')).toBeNull()
  })

  it('ignores malformed JSON and non-object payloads', () => {
    expect(parseChatEventLine('not json')).toBeNull()
    expect(parseChatEventLine('{"type":')).toBeNull()
    expect(parseChatEventLine('"text"')).toBeNull()
    expect(parseChatEventLine('[1,2,3]')).toBeNull()
    expect(parseChatEventLine('null')).toBeNull()
  })
})

describe('parseChatEventChunk', () => {
  it('returns complete lines and keeps the remainder', () => {
    const buffer = '{"type":"text","delta":"a"}\n{"type":"text","delta":"b"}\n{"type":"done"'
    const { events, rest } = parseChatEventChunk(buffer)
    expect(events).toHaveLength(2)
    expect(rest).toBe('{"type":"done"')
  })

  it('drops invalid lines without losing the valid ones', () => {
    const { events, rest } = parseChatEventChunk(
      'garbage\n{"type":"done"}\n',
    )
    expect(events).toEqual([{ type: 'done' }])
    expect(rest).toBe('')
  })

  it('handles a chunk without a newline', () => {
    const { events, rest } = parseChatEventChunk('{"type":"status"')
    expect(events).toHaveLength(0)
    expect(rest).toBe('{"type":"status"')
  })
})
