import type { ChatEvent } from './types'

/**
 * The wire format between the agent service and its clients is NDJSON: one
 * `ChatEvent` per line. Parsing lives here so the API proxy, the desktop and
 * the tests all agree on what a valid event is.
 */

const eventTypes = new Set([
  'status',
  'tool',
  'tool_output',
  'artifact',
  'text',
  'done',
  'error',
])

/** Parse one NDJSON line. Unknown types and malformed JSON are ignored. */
export function parseChatEventLine(line: string): ChatEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const event = parsed as { type?: unknown }
  if (typeof event.type !== 'string' || !eventTypes.has(event.type)) return null
  return parsed as ChatEvent
}

/**
 * Split a buffer into complete NDJSON events, returning the events and the
 * remainder that has not seen a newline yet.
 */
export function parseChatEventChunk(buffer: string): {
  events: ChatEvent[]
  rest: string
} {
  const events: ChatEvent[] = []
  let rest = buffer
  let index = rest.indexOf('\n')
  while (index !== -1) {
    const event = parseChatEventLine(rest.slice(0, index))
    if (event) events.push(event)
    rest = rest.slice(index + 1)
    index = rest.indexOf('\n')
  }
  return { events, rest }
}
