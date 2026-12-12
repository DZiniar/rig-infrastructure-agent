import {
  memo,
  useCallback,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { Activity, X } from 'lucide-react'
import type {
  DiagramKind,
  DiagramNode,
  DiagramNodeDetail,
  DiagramSpec,
} from '@rig/shared'
import { cn } from '@/lib/utils'
import {
  describeDiagram,
  fitText,
  layoutGraph,
  layoutSequence,
  type LayoutEdge,
  type LayoutNode,
  type SequenceMessage,
} from '@/lib/diagram-layout'

export const KIND_LABEL: Record<DiagramKind, string> = {
  flow: 'flow',
  class: 'class',
  sequence: 'sequence',
}

const NODE_ACCENT: Record<NonNullable<DiagramNode['kind']>, string> = {
  actor: 'var(--chart-accent)',
  service: 'var(--chart-accent)',
  component: 'var(--chart-accent)',
  database: 'var(--chart-warn)',
  queue: 'var(--chart-warn)',
  note: 'var(--muted-2)',
}

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

function nodeAccent(node: Pick<DiagramNode, 'kind'>): string {
  return NODE_ACCENT[node.kind ?? 'service']
}

function nodeFacts(node: DiagramNode): DiagramNodeDetail[] {
  return node.details ?? []
}

function hasNodeDetails(node: DiagramNode): boolean {
  return Boolean(node.description?.trim()) || nodeFacts(node).length > 0
}

/** The exact service name the agent attached, when it had one from a tool. */
export function nodeServiceName(node: DiagramNode): string | null {
  const service = node.service?.trim()
  return service ? service : null
}

/**
 * The name used to look the node up in observability. A node with an explicit
 * service wins; otherwise the label is a best-effort match against log
 * services, so older saved diagrams can still open something useful.
 */
export function nodeServiceQuery(node: DiagramNode): string {
  return nodeServiceName(node) ?? node.label.trim()
}

const STATUS_LABEL = /^(status|state|health|healthcheck|uptime|ready|readiness|liveness)$/i

/** A one-glance summary for the hover tooltip, never longer than a few lines. */
export function nodeHoverSummary(node: DiagramNode): string {
  const lines = [node.label]
  if (node.detail) lines.push(node.detail)
  if (node.description) lines.push(node.description)
  // Status-like facts come first, so a broken service is visible on hover.
  const facts = [...nodeFacts(node)].sort(
    (a, b) =>
      Number(STATUS_LABEL.test(b.label)) - Number(STATUS_LABEL.test(a.label)),
  )
  for (const fact of facts.slice(0, 4)) {
    lines.push(`${fact.label}: ${fact.value}`)
  }
  if (nodeServiceName(node)) {
    lines.push('Select the node for logs and details')
  }
  return lines.join('\n')
}

/** Colour a status-like fact so a broken service reads at a glance. */
function statusTone(value: string): 'ok' | 'warn' | 'bad' | null {
  const text = value.toLowerCase()
  if (/(error|fail|down|crash|unreachable|dead|panic|stopped|exited)/.test(text)) {
    return 'bad'
  }
  if (/(warn|degrad|restart|pending|starting|unknown)/.test(text)) {
    return 'warn'
  }
  if (/(ok|healthy|running|active|up|ready|live|passing|online|connected)/.test(text)) {
    return 'ok'
  }
  return null
}

const statusDot: Record<'ok' | 'warn' | 'bad', string> = {
  ok: 'bg-ring shadow-[0_0_6px_var(--ring-glow)]',
  warn: 'bg-warn',
  bad: 'bg-destructive',
}

export type DiagramInteraction = {
  selectedId: string | null
  activeId: string | null
  panelId: string
  toggle: (id: string) => void
  setHover: (id: string | null) => void
  setFocus: (id: string | null) => void
}

/**
 * Selection, hover and focus state for one diagram, shared by the chat card
 * and the full-screen canvas so a node behaves the same in both.
 */
export function useDiagramSelection(diagram: DiagramSpec) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const panelId = `diagram-details-${useId().replace(/:/g, '')}`
  const selectedNode =
    diagram.nodes.find((node) => node.id === selectedId) ?? null
  const inspectable = diagram.nodes.some(hasNodeDetails)

  const toggle = useCallback((id: string) => {
    setSelectedId((current) => (current === id ? null : id))
  }, [])

  // A stable object keeps the drawing memoised while the camera pans.
  const interaction: DiagramInteraction = useMemo(
    () => ({
      selectedId,
      activeId: hoverId ?? focusId,
      panelId,
      toggle,
      setHover: setHoverId,
      setFocus: setFocusId,
    }),
    [selectedId, hoverId, focusId, panelId, toggle],
  )

  return {
    interaction,
    selectedNode,
    panelId,
    inspectable,
    close: () => setSelectedId(null),
  }
}

/** The size the diagram wants at 100%; the camera frames exactly this box. */
export function diagramNaturalSize(diagram: DiagramSpec): {
  width: number
  height: number
} {
  const layout =
    diagram.kind === 'sequence' ? layoutSequence(diagram) : layoutGraph(diagram)
  return { width: layout.width, height: layout.height }
}

function ArrowMarker({ id }: { id: string }) {
  return (
    <marker
      id={id}
      viewBox="0 0 10 10"
      refX="9.5"
      refY="5"
      markerWidth="6"
      markerHeight="6"
      orient="auto-start-reverse"
    >
      <path d="M0 0.8 L10 5 L0 9.2 z" fill="var(--muted-2)" />
    </marker>
  )
}

/** A label with a card-coloured plate, so a line never runs through the text. */
function EdgeLabel({
  label,
  x,
  y,
  width,
  anchor = 'middle',
}: {
  label: string
  x: number
  y: number
  width: number
  anchor?: 'middle' | 'start'
}) {
  const left = anchor === 'middle' ? x - width / 2 : x
  return (
    <g>
      <rect
        x={left}
        y={y - 7.5}
        width={Math.max(width, 16)}
        height={15}
        rx={4}
        fill="var(--card)"
        fillOpacity="0.94"
      />
      <text
        x={anchor === 'middle' ? x : x + 5}
        y={y + 0.5}
        textAnchor={anchor === 'middle' ? 'middle' : 'start'}
        dominantBaseline="middle"
        fontSize="10.5"
        fill="var(--muted-foreground)"
      >
        {label}
      </text>
    </g>
  )
}

function GraphEdge({
  edge,
  markerId,
  dimmed,
}: {
  edge: LayoutEdge
  markerId: string
  dimmed: boolean
}) {
  return (
    <g
      opacity={dimmed ? 0.22 : 1}
      className="transition-opacity duration-150"
    >
      <path
        d={edge.path}
        fill="none"
        stroke="var(--muted-2)"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeDasharray={edge.dashed ? '5 4' : undefined}
        markerEnd={`url(#${markerId})`}
        opacity="0.9"
      />
      {edge.label ? (
        <EdgeLabel
          label={edge.label}
          x={edge.labelX}
          y={edge.labelY}
          width={edge.labelWidth}
        />
      ) : null}
    </g>
  )
}

function ClassNode({ node }: { node: LayoutNode }) {
  const fields = node.fields ?? []
  const methods = node.methods ?? []
  const methodDividerY = node.y + 30 + fields.length * 15 + 3
  const methodStart = methodDividerY + 14
  return (
    <>
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx="9"
        fill="var(--card)"
        stroke="var(--border)"
        strokeWidth="1"
      />
      <path
        d={`M${node.x + 1} ${node.y + 9} a8 8 0 0 1 8 -8 h${node.width - 18} a8 8 0 0 1 8 8`}
        fill="none"
        stroke={nodeAccent(node)}
        strokeWidth="2.5"
        strokeLinecap="round"
        opacity="0.85"
      />
      <text
        x={node.x + node.width / 2}
        y={node.y + 20}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize="12"
        fontWeight="600"
        fill="var(--foreground)"
      >
        {fitText(node.label, (node.width - 22) / 7)}
      </text>
      <line
        x1={node.x + 1}
        y1={node.y + 30}
        x2={node.x + node.width - 1}
        y2={node.y + 30}
        stroke="var(--border)"
        strokeWidth="1"
      />
      {fields.map((field, index) => (
        <text
          key={`field-${index}`}
          x={node.x + 12}
          y={node.y + 44 + index * 15}
          fontSize="10.5"
          fill="var(--muted-foreground)"
          fontFamily="var(--font-mono)"
        >
          {fitText(field, (node.width - 26) / 5.9)}
        </text>
      ))}
      {methods.length > 0 ? (
        <>
          <line
            x1={node.x + 1}
            y1={methodDividerY}
            x2={node.x + node.width - 1}
            y2={methodDividerY}
            stroke="var(--border)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          {methods.map((method, index) => (
            <text
              key={`method-${index}`}
              x={node.x + 12}
              y={methodStart + index * 15}
              fontSize="10.5"
              fill="var(--foreground)"
              fontFamily="var(--font-mono)"
            >
              {fitText(method, (node.width - 26) / 5.9)}
            </text>
          ))}
        </>
      ) : null}
    </>
  )
}

function FlowNode({ node }: { node: LayoutNode }) {
  return (
    <>
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx="9"
        fill="var(--card)"
        stroke="var(--border)"
        strokeWidth="1"
      />
      <path
        d={`M${node.x + 1} ${node.y + 9} a8 8 0 0 1 8 -8 h${node.width - 18} a8 8 0 0 1 8 8`}
        fill="none"
        stroke={nodeAccent(node)}
        strokeWidth="2.5"
        strokeLinecap="round"
        opacity="0.85"
      />
      <text
        x={node.x + 15}
        y={node.y + 21}
        dominantBaseline="middle"
        fontSize="12"
        fontWeight="600"
        fill="var(--foreground)"
      >
        {fitText(node.label, (node.width - 28) / 7)}
      </text>
      {node.detail ? (
        <text
          x={node.x + 15}
          y={node.y + 39}
          dominantBaseline="middle"
          fontSize="10.5"
          fill="var(--muted-2)"
        >
          {fitText(node.detail, (node.width - 28) / 5.9)}
        </text>
      ) : (
        <text
          x={node.x + 15}
          y={node.y + 39}
          dominantBaseline="middle"
          fontSize="8.5"
          letterSpacing="0.09em"
          fill="var(--muted-2)"
        >
          {(node.kind ?? 'service').toUpperCase()}
        </text>
      )}
    </>
  )
}

/** One focusable node: click or Enter opens its details, Escape closes them. */
function NodeHit({
  node,
  box,
  interaction,
  children,
}: {
  node: DiagramNode
  box: { x: number; y: number; width: number; height: number }
  interaction: DiagramInteraction
  children: ReactNode
}) {
  const selected = interaction.selectedId === node.id
  const active = interaction.activeId === node.id
  return (
    <g
      data-diagram-node={node.id}
      role="button"
      tabIndex={0}
      aria-label={`${node.label}, ${node.kind ?? 'service'}`}
      aria-expanded={selected}
      aria-controls={selected ? interaction.panelId : undefined}
      className="cursor-pointer outline-none"
      onClick={() => interaction.toggle(node.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          interaction.toggle(node.id)
        }
        if (event.key === 'Escape' && selected) {
          interaction.toggle(node.id)
        }
      }}
      onPointerEnter={() => interaction.setHover(node.id)}
      onPointerLeave={() => interaction.setHover(null)}
      onFocus={() => interaction.setFocus(node.id)}
      onBlur={() => interaction.setFocus(null)}
    >
      <title>{nodeHoverSummary(node)}</title>
      <rect
        x={box.x - 4}
        y={box.y - 4}
        width={box.width + 8}
        height={box.height + 8}
        rx={13}
        fill="var(--ring)"
        fillOpacity={selected ? 0.07 : 0}
        stroke={nodeAccent(node)}
        strokeWidth={2}
        strokeOpacity={selected ? 1 : active ? 0.5 : 0}
        className="transition-[stroke-opacity,fill-opacity] duration-150"
      />
      {children}
    </g>
  )
}

/**
 * `natural` draws the SVG at the size the layout asked for, so the camera can
 * scale it without the browser pre-squashing the text. The chat card keeps the
 * default responsive width.
 */
export function GraphDiagram({
  diagram,
  interaction,
  natural = false,
}: {
  diagram: DiagramSpec
  interaction: DiagramInteraction
  natural?: boolean
}) {
  const markerId = `arrow-${useId().replace(/:/g, '')}`
  const layout = layoutGraph(diagram)
  const nodeById = new Map(diagram.nodes.map((node) => [node.id, node]))
  const focusId = interaction.selectedId ?? interaction.activeId

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={natural ? layout.width : undefined}
      height={natural ? layout.height : undefined}
      role="group"
      aria-label={describeDiagram(diagram)}
      className={natural ? 'block' : 'h-auto w-full'}
    >
      <defs>
        <ArrowMarker id={markerId} />
      </defs>
      {layout.edges.map((edge, index) => (
        <GraphEdge
          key={`edge-${edge.from}-${edge.to}-${index}`}
          edge={edge}
          markerId={markerId}
          dimmed={
            focusId !== null &&
            edge.from !== focusId &&
            edge.to !== focusId
          }
        />
      ))}
      {layout.nodes.map((node) => {
        const source = nodeById.get(node.id)
        if (!source) return null
        return (
          <NodeHit
            key={`node-${node.id}`}
            node={source}
            box={node}
            interaction={interaction}
          >
            {diagram.kind === 'class' ? (
              <ClassNode node={node} />
            ) : (
              <FlowNode node={node} />
            )}
          </NodeHit>
        )
      })}
    </svg>
  )
}

function SequenceMessageLine({
  message,
  markerId,
  dimmed,
}: {
  message: SequenceMessage
  markerId: string
  dimmed: boolean
}) {
  if (message.self) {
    return (
      <g
        opacity={dimmed ? 0.22 : 1}
        className="transition-opacity duration-150"
      >
        <path
          d={`M${message.fromX} ${message.y} h30 v-20 h-30`}
          fill="none"
          stroke="var(--muted-2)"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={message.dashed ? '5 4' : undefined}
          markerEnd={`url(#${markerId})`}
        />
        {message.label ? (
          <EdgeLabel
            label={message.label}
            x={message.labelX}
            y={message.labelY - 4}
            width={message.labelWidth}
            anchor="start"
          />
        ) : null}
      </g>
    )
  }
  return (
    <g
      opacity={dimmed ? 0.22 : 1}
      className="transition-opacity duration-150"
    >
      <line
        x1={message.fromX}
        y1={message.y}
        x2={message.toX}
        y2={message.y}
        stroke="var(--muted-2)"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeDasharray={message.dashed ? '5 4' : undefined}
        markerEnd={`url(#${markerId})`}
        opacity="0.9"
      />
      {message.label ? (
        <EdgeLabel
          label={message.label}
          x={message.labelX}
          y={message.labelY}
          width={message.labelWidth}
        />
      ) : null}
    </g>
  )
}

export function SequenceDiagram({
  diagram,
  interaction,
  natural = false,
}: {
  diagram: DiagramSpec
  interaction: DiagramInteraction
  natural?: boolean
}) {
  const markerId = `arrow-${useId().replace(/:/g, '')}`
  const layout = layoutSequence(diagram)
  const nodeById = new Map(diagram.nodes.map((node) => [node.id, node]))
  const headerTop = 14
  const headerHeight = 40
  const footerTop = layout.height - 30 - 10
  const focusId = interaction.selectedId ?? interaction.activeId

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={natural ? layout.width : undefined}
      height={natural ? layout.height : undefined}
      role="group"
      aria-label={describeDiagram(diagram)}
      className={natural ? 'block' : 'h-auto w-full'}
    >
      <defs>
        <ArrowMarker id={markerId} />
      </defs>
      {layout.participants.map((participant) => (
        <g key={`lifeline-${participant.id}`}>
          <line
            x1={participant.x}
            y1={headerTop + headerHeight}
            x2={participant.x}
            y2={footerTop}
            stroke="var(--border)"
            strokeWidth="1"
            strokeDasharray="3 5"
            opacity={
              focusId === null || focusId === participant.id ? 1 : 0.3
            }
            className="transition-opacity duration-150"
          />
        </g>
      ))}
      {layout.messages.map((message, index) => (
        <SequenceMessageLine
          key={`message-${index}`}
          message={message}
          markerId={markerId}
          dimmed={
            focusId !== null &&
            message.from !== focusId &&
            message.to !== focusId
          }
        />
      ))}
      {layout.participants.map((participant) => {
        const node = nodeById.get(participant.id)
        if (!node) return null
        return (
          <g key={`participant-${participant.id}`}>
            <rect
              x={participant.x - participant.width / 2}
              y={footerTop}
              width={participant.width}
              height="30"
              rx="7"
              fill="var(--card)"
              stroke="var(--border)"
              strokeWidth="1"
              opacity={focusId === null || focusId === participant.id ? 1 : 0.4}
              className="transition-opacity duration-150"
            />
            <text
              x={participant.x}
              y={footerTop + 16}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="10.5"
              fill="var(--muted-foreground)"
              opacity={focusId === null || focusId === participant.id ? 1 : 0.4}
              className="transition-opacity duration-150"
            >
              {participant.label}
            </text>
            <NodeHit
              node={node}
              box={{
                x: participant.x - participant.width / 2,
                y: headerTop,
                width: participant.width,
                height: headerHeight,
              }}
              interaction={interaction}
            >
              <rect
                x={participant.x - participant.width / 2}
                y={headerTop}
                width={participant.width}
                height={headerHeight}
                rx="8"
                fill="var(--card)"
                stroke="var(--border)"
                strokeWidth="1"
              />
              <path
                d={`M${participant.x - participant.width / 2 + 1} ${headerTop + 8} a7 7 0 0 1 7 -7 h${participant.width - 16} a7 7 0 0 1 7 7`}
                fill="none"
                stroke={nodeAccent(participant)}
                strokeWidth="2.5"
                strokeLinecap="round"
                opacity="0.85"
              />
              <text
                x={participant.x}
                y={headerTop + headerHeight / 2 + 1}
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize="11.5"
                fontWeight="600"
                fill="var(--foreground)"
              >
                {participant.label}
              </text>
            </NodeHit>
          </g>
        )
      })}
    </svg>
  )
}

/**
 * The drawing alone, memoised so a pan that only moves the camera does not
 * re-lay out the graph on every pointer move.
 */
export const DiagramDrawing = memo(function DiagramDrawing({
  diagram,
  interaction,
  natural = false,
}: {
  diagram: DiagramSpec
  interaction: DiagramInteraction
  natural?: boolean
}) {
  return diagram.kind === 'sequence' ? (
    <SequenceDiagram
      diagram={diagram}
      interaction={interaction}
      natural={natural}
    />
  ) : (
    <GraphDiagram
      diagram={diagram}
      interaction={interaction}
      natural={natural}
    />
  )
})

export function NodeDetailsPanel({
  node,
  id,
  onClose,
  onOpenService,
  className,
}: {
  node: DiagramNode
  id: string
  onClose: () => void
  onOpenService?: (service: string) => void
  className?: string
}) {
  const facts = nodeFacts(node)
  const service = nodeServiceName(node)
  return (
    <div
      id={id}
      role="region"
      aria-label={`${node.label} details`}
      className={cn(
        'mt-3 rounded-lg border border-border/70 bg-background/50 p-3',
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[13px] leading-5 font-semibold">
              {node.label}
            </span>
            <span className="rounded border border-border/70 px-1.5 py-0.5 font-mono text-[9px] tracking-[0.08em] text-muted-2 uppercase">
              {node.kind ?? 'service'}
            </span>
            {node.detail ? (
              <span className="font-mono text-[10.5px] text-muted-2">
                {node.detail}
              </span>
            ) : null}
          </div>
          {node.description ? (
            <p className="mt-2 text-[12.5px] leading-5 text-muted-foreground">
              {node.description}
            </p>
          ) : (
            <p className="mt-2 text-[12.5px] leading-5 text-muted-2">
              No description saved for this node yet. Ask the agent to describe
              this service.
            </p>
          )}
          {facts.length > 0 ? (
            <dl className="mt-3 grid gap-x-5 gap-y-1.5 sm:grid-cols-2">
              {facts.map((fact, index) => {
                const tone = STATUS_LABEL.test(fact.label)
                  ? statusTone(fact.value)
                  : null
                return (
                  <div
                    key={`${fact.label}-${index}`}
                    className="flex min-w-0 items-baseline justify-between gap-3 border-t border-border/50 pt-1.5"
                  >
                    <dt className="shrink-0 font-mono text-[10px] tracking-[0.06em] text-muted-2 uppercase">
                      {fact.label}
                    </dt>
                    <dd
                      className="flex min-w-0 items-center justify-end gap-1.5 text-right text-[12px] text-foreground"
                      title={fact.value}
                    >
                      {tone ? (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'size-1.5 shrink-0 rounded-full',
                            statusDot[tone],
                          )}
                        />
                      ) : null}
                      <span className="min-w-0 truncate">{fact.value}</span>
                    </dd>
                  </div>
                )
              })}
            </dl>
          ) : null}
          {onOpenService ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/50 pt-2.5">
              <button
                type="button"
                onClick={() => onOpenService(nodeServiceQuery(node))}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md border border-border bg-field px-2 py-1 text-[11.5px] font-medium text-foreground transition-colors hover:bg-accent',
                  focusRing,
                )}
              >
                <Activity className="size-3.5 text-ring" aria-hidden="true" />
                Open observability
              </button>
              {service ? (
                <span className="min-w-0 truncate font-mono text-[10px] text-muted-2">
                  {service}
                </span>
              ) : (
                <span className="text-[10.5px] text-muted-2">
                  No exact service name saved for this node.
                </span>
              )}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close node details"
          className={cn(
            'grid size-6 shrink-0 place-items-center rounded-md text-muted-2 transition-colors hover:bg-accent/60 hover:text-foreground',
            focusRing,
          )}
        >
          <X className="size-3.5" strokeWidth={2} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

