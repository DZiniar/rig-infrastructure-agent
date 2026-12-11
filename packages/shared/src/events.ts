import type {
  ChartSpec,
  ChatEvent,
  DiagramSpec,
  StatsSpec,
} from './types'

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
  'stats',
  'diagram',
  'text',
  'done',
  'error',
])

const risks = new Set(['read', 'write', 'destructive'])
const decisions = new Set(['allow', 'deny', 'timeout'])
const capabilities = new Set([
  'read_workspace',
  'read_external',
  'write',
  'exec',
  'ssh',
  'ssh_write',
  'ssh_exec',
  'infra',
  'docker',
])

function validPermission(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const permission = value as Record<string, unknown>
  if (
    typeof permission.capability !== 'string' ||
    !capabilities.has(permission.capability)
  ) {
    return false
  }
  if (permission.ssh !== undefined) {
    const ssh = permission.ssh
    if (!ssh || typeof ssh !== 'object' || Array.isArray(ssh)) return false
    const target = ssh as Record<string, unknown>
    if (
      typeof target.host !== 'string' ||
      typeof target.user !== 'string' ||
      typeof target.workspace !== 'string'
    ) {
      return false
    }
    if (target.port !== undefined && typeof target.port !== 'number') return false
    for (const key of ['identityFile', 'knownHosts']) {
      if (target[key] !== undefined && typeof target[key] !== 'string') {
        return false
      }
    }
  }
  if (permission.commands === undefined) return true
  return (
    Array.isArray(permission.commands) &&
    permission.commands.every((item) => typeof item === 'string')
  )
}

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
    typeof approval.expiresAt === 'number' &&
    (approval.permission === undefined || validPermission(approval.permission))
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
    (chart.kind !== 'bar' &&
      chart.kind !== 'line' &&
      chart.kind !== 'area' &&
      chart.kind !== 'pie') ||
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

/** Check the metric tile spec shared by the agent tool, the run log and the UI. */
export function isStatsSpec(value: unknown): value is StatsSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const stats = value as Record<string, unknown>
  if (
    !Array.isArray(stats.items) ||
    stats.items.length < 1 ||
    stats.items.length > 8
  ) {
    return false
  }
  if (
    stats.title !== undefined &&
    (typeof stats.title !== 'string' ||
      !stats.title.trim() ||
      stats.title.length > 120)
  ) {
    return false
  }
  if (
    stats.description !== undefined &&
    (typeof stats.description !== 'string' || stats.description.length > 500)
  ) {
    return false
  }
  return stats.items.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const entry = item as Record<string, unknown>
    if (
      typeof entry.label !== 'string' ||
      !entry.label.trim() ||
      entry.label.length > 40 ||
      typeof entry.value !== 'string' ||
      !entry.value.trim() ||
      entry.value.length > 24
    ) {
      return false
    }
    for (const key of ['hint', 'change'] as const) {
      const value = entry[key]
      if (value === undefined) continue
      const limit = key === 'hint' ? 80 : 24
      if (typeof value !== 'string' || value.length > limit) return false
    }
    return (
      entry.trend === undefined ||
      entry.trend === 'up' ||
      entry.trend === 'down' ||
      entry.trend === 'flat'
    )
  })
}

/** Check the diagram spec shared by the agent tool, the run log and the UI. */
export function isDiagramSpec(value: unknown): value is DiagramSpec {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const diagram = value as Record<string, unknown>
  if (
    typeof diagram.id !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(diagram.id) ||
    typeof diagram.title !== 'string' ||
    !diagram.title.trim() ||
    diagram.title.length > 120 ||
    (diagram.kind !== 'flow' &&
      diagram.kind !== 'class' &&
      diagram.kind !== 'sequence') ||
    !Array.isArray(diagram.nodes) ||
    diagram.nodes.length < 1 ||
    diagram.nodes.length > 16 ||
    !Array.isArray(diagram.edges) ||
    diagram.edges.length > 32
  ) {
    return false
  }
  if (
    diagram.description !== undefined &&
    (typeof diagram.description !== 'string' ||
      diagram.description.length > 500)
  ) {
    return false
  }

  const nodeKinds = new Set([
    'service',
    'database',
    'queue',
    'actor',
    'component',
    'note',
  ])
  const ids = new Set<string>()
  for (const node of diagram.nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return false
    const entry = node as Record<string, unknown>
    if (
      typeof entry.id !== 'string' ||
      !/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(entry.id) ||
      ids.has(entry.id) ||
      typeof entry.label !== 'string' ||
      !entry.label.trim() ||
      entry.label.length > 80
    ) {
      return false
    }
    ids.add(entry.id)
    if (
      entry.kind !== undefined &&
      (typeof entry.kind !== 'string' || !nodeKinds.has(entry.kind))
    ) {
      return false
    }
    if (
      entry.detail !== undefined &&
      (typeof entry.detail !== 'string' || entry.detail.length > 80)
    ) {
      return false
    }
    if (
      entry.description !== undefined &&
      (typeof entry.description !== 'string' ||
        !entry.description.trim() ||
        entry.description.length > 600)
    ) {
      return false
    }
    if (
      entry.details !== undefined &&
      (!Array.isArray(entry.details) ||
        entry.details.length > 8 ||
        entry.details.some((detail) => {
          if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
            return true
          }
          const fact = detail as Record<string, unknown>
          return (
            typeof fact.label !== 'string' ||
            !fact.label.trim() ||
            fact.label.length > 40 ||
            typeof fact.value !== 'string' ||
            !fact.value.trim() ||
            fact.value.length > 120
          )
        }))
    ) {
      return false
    }
    for (const key of ['fields', 'methods'] as const) {
      const lines = entry[key]
      if (lines === undefined) continue
      if (
        !Array.isArray(lines) ||
        lines.length > 6 ||
        lines.some(
          (line) =>
            typeof line !== 'string' || !line.trim() || line.length > 60,
        )
      ) {
        return false
      }
    }
  }

  return diagram.edges.every((edge) => {
    if (!edge || typeof edge !== 'object' || Array.isArray(edge)) return false
    const entry = edge as Record<string, unknown>
    return (
      typeof entry.from === 'string' &&
      ids.has(entry.from) &&
      typeof entry.to === 'string' &&
      ids.has(entry.to) &&
      (entry.label === undefined ||
        (typeof entry.label === 'string' && entry.label.length <= 80)) &&
      (entry.style === undefined ||
        entry.style === 'solid' ||
        entry.style === 'dashed')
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
    stats?: unknown
    diagram?: unknown
  }
  if (typeof event.type !== 'string' || !eventTypes.has(event.type)) return null
  if (event.type === 'approval' && !validApproval(event.approval)) return null
  if (event.type === 'approval_result' && !validApprovalResult(event.result)) {
    return null
  }
  if (event.type === 'chart' && !isChartSpec(event.chart)) return null
  if (event.type === 'stats' && !isStatsSpec(event.stats)) return null
  if (event.type === 'diagram' && !isDiagramSpec(event.diagram)) return null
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
