import type { ChartSpec, ChatEvent } from './types'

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
  'approval',
  'approval_result',
  'chart',
  'text',
  'done',
  'error',
])

const risks = new Set(['read', 'write', 'destructive'])
const decisions = new Set(['allow', 'deny', 'timeout'])

function validApproval(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const approval = value as Record<string, unknown>
  return (
    typeof approval.id === 'string' &&
    approval.id.length > 0 &&
    typeof approval.runId === 'string' &&
    typeof approval.tool === 'string' &&
    typeof approval.risk === 'string' &&
    risks.has(approval.risk) &&
    typeof approval.summary === 'string' &&
    typeof approval.expiresAt === 'number'
  )
}

function validApprovalResult(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const result = value as Record<string, unknown>
  return (
    typeof result.id === 'string' &&
    result.id.length > 0 &&
    typeof result.decision === 'string' &&
    decisions.has(result.decision)
  )
}

/** Check the chart spec shared by the agent tool, the run log and the UI. */
export function isChartSpec(value: unknown): value is ChartSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const chart = value as Record<string, unknown>
  if (
    typeof chart.title !== 'string' ||
    !chart.title.trim() ||
    typeof chart.unit !== 'string' ||
    !chart.unit.trim() ||
    (chart.kind !== 'bar' && chart.kind !== 'line') ||
    !Array.isArray(chart.points) ||
    chart.points.length < 1 ||
    chart.points.length > 24
  ) {
    return false
  }
  if (
    chart.description !== undefined &&
    (typeof chart.description !== 'string' || chart.description.length > 500)
  ) {
    return false
  }
  return chart.points.every((point) => {
    if (!point || typeof point !== 'object' || Array.isArray(point)) return false
    const entry = point as Record<string, unknown>
    return (
      typeof entry.label === 'string' &&
      entry.label.trim().length > 0 &&
      typeof entry.value === 'number' &&
      Number.isFinite(entry.value)
    )
  })
}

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
  const event = parsed as {
    type?: unknown
    approval?: unknown
    result?: unknown
    chart?: unknown
  }
  if (typeof event.type !== 'string' || !eventTypes.has(event.type)) return null
  if (event.type === 'approval' && !validApproval(event.approval)) return null
  if (event.type === 'approval_result' && !validApprovalResult(event.result)) {
    return null
  }
  if (event.type === 'chart' && !isChartSpec(event.chart)) return null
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
