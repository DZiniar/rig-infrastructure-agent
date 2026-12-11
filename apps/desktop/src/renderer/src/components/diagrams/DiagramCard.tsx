import { useId } from 'react'
import type {
  DiagramEdge,
  DiagramNode,
  DiagramNodeKind,
  DiagramSpec,
} from '@rig/shared'
import { cn } from '@/lib/utils'

const WIDTH = 640
const PADDING = 22
const GAP_X = 24
const GAP_Y = 20

const KIND_LABEL: Record<DiagramSpec['kind'], string> = {
  flow: 'flow',
  class: 'class',
  sequence: 'sequence',
}

const NODE_ACCENT: Record<DiagramNodeKind, string> = {
  actor: 'var(--chart-accent)',
  service: 'var(--chart-accent)',
  component: 'var(--chart-accent)',
  database: 'var(--chart-warn)',
  queue: 'var(--chart-warn)',
  note: 'var(--muted-2)',
}

type Rect = { x: number; y: number; width: number; height: number }

function nodeLines(node: DiagramNode): number {
  return (node.fields?.length ?? 0) + (node.methods?.length ?? 0)
}

function nodeHeight(node: DiagramNode, kind: DiagramSpec['kind']): number {
  if (kind === 'class') return 36 + nodeLines(node) * 14
  return node.detail ? 62 : 52
}

function nodeAccent(node: DiagramNode): string {
  return NODE_ACCENT[node.kind ?? 'service']
}

function describe(diagram: DiagramSpec): string {
  if (diagram.description?.trim()) return diagram.description.trim()
  const nodes = diagram.nodes.map((node) => node.label).join(', ')
  const edges = diagram.edges
    .map((edge) => `${edge.from} to ${edge.to}`)
    .join('; ')
  const connections = edges ? ` Arrows: ${edges}.` : ''
  return `${KIND_LABEL[diagram.kind]} diagram titled "${diagram.title}" with ${diagram.nodes.length} nodes: ${nodes}.${connections}`
}

/** Where a line from the centre of `rect` towards `target` leaves the box. */
function borderPoint(rect: Rect, target: { x: number; y: number }) {
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const dx = target.x - cx
  const dy = target.y - cy
  if (dx === 0 && dy === 0) return { x: cx, y: cy }
  const scaleX = dx === 0 ? Number.POSITIVE_INFINITY : rect.width / 2 / Math.abs(dx)
  const scaleY =
    dy === 0 ? Number.POSITIVE_INFINITY : rect.height / 2 / Math.abs(dy)
  const scale = Math.min(scaleX, scaleY)
  return { x: cx + dx * scale, y: cy + dy * scale }
}

function edgeLabel(
  edge: DiagramEdge,
  x: number,
  y: number,
  key: string,
) {
  if (!edge.label?.trim()) return null
  return (
    <text
      key={key}
      x={x}
      y={y}
      textAnchor="middle"
      dominantBaseline="middle"
      fontSize="10.5"
      fill="var(--muted-foreground)"
      stroke="var(--card)"
      strokeWidth="4"
      paintOrder="stroke"
    >
      {edge.label.length > 28 ? `${edge.label.slice(0, 27).trimEnd()}…` : edge.label}
    </text>
  )
}

function GraphDiagram({ diagram }: { diagram: DiagramSpec }) {
  const markerId = `arrow-${useId().replace(/:/g, '')}`
  const columns =
    diagram.kind === 'class'
      ? Math.min(2, diagram.nodes.length)
      : Math.min(3, diagram.nodes.length)
  const rows = Math.ceil(diagram.nodes.length / columns)
  const boxWidth =
    (WIDTH - PADDING * 2 - GAP_X * (columns - 1)) / Math.max(columns, 1)

  const rowHeights: number[] = []
  for (let row = 0; row < rows; row += 1) {
    const rowNodes = diagram.nodes.slice(row * columns, row * columns + columns)
    rowHeights.push(Math.max(...rowNodes.map((node) => nodeHeight(node, diagram.kind))))
  }

  const rects = new Map<string, Rect>()
  diagram.nodes.forEach((node, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const offset = rowHeights
      .slice(0, row)
      .reduce((sum, height) => sum + height + GAP_Y, 0)
    rects.set(node.id, {
      x: PADDING + column * (boxWidth + GAP_X),
      y: PADDING + offset,
      width: boxWidth,
      height: nodeHeight(node, diagram.kind),
    })
  })

  const height =
    PADDING * 2 +
    rowHeights.reduce((sum, value) => sum + value, 0) +
    GAP_Y * Math.max(rows - 1, 0)

  const edges = diagram.edges.map((edge, index) => {
    const source = rects.get(edge.from)
    const target = rects.get(edge.to)
    if (!source || !target) return null
    const sourceCentre = {
      x: source.x + source.width / 2,
      y: source.y + source.height / 2,
    }
    const targetCentre = {
      x: target.x + target.width / 2,
      y: target.y + target.height / 2,
    }
    const start = borderPoint(source, targetCentre)
    const end = borderPoint(target, sourceCentre)
    const dashed = edge.style === 'dashed'
    const key = `edge-${index}`
    if (edge.from === edge.to) {
      const x = source.x + source.width
      const y = source.y + source.height / 2
      return (
        <g key={key}>
          <path
            d={`M${x} ${y} C${x + 34} ${y - 34}, ${x + 34} ${y + 34}, ${x} ${y + 12}`}
            fill="none"
            stroke="var(--muted-2)"
            strokeWidth="1.5"
            strokeDasharray={dashed ? '5 4' : undefined}
            markerEnd={`url(#${markerId})`}
          />
          {edgeLabel(edge, x + 44, y, `${key}-label`)}
        </g>
      )
    }
    return (
      <g key={key}>
        <line
          x1={start.x}
          y1={start.y}
          x2={end.x}
          y2={end.y}
          stroke="var(--muted-2)"
          strokeWidth="1.5"
          strokeDasharray={dashed ? '5 4' : undefined}
          markerEnd={`url(#${markerId})`}
        />
        {edgeLabel(
          edge,
          (start.x + end.x) / 2,
          (start.y + end.y) / 2 - 7,
          `${key}-label`,
        )}
      </g>
    )
  })

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${height}`}
      role="img"
      aria-label={describe(diagram)}
      className="h-auto w-full"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0 0 L10 5 L0 10 z" fill="var(--muted-2)" />
        </marker>
      </defs>
      {edges}
      {diagram.nodes.map((node) => {
        const rect = rects.get(node.id)
        if (!rect) return null
        const isClass = diagram.kind === 'class'
        const accent = nodeAccent(node)
        return (
          <g key={`node-${node.id}`}>
            <rect
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
              rx="8"
              fill="var(--card)"
              stroke="var(--border)"
              strokeWidth="1"
            />
            <rect
              x={rect.x}
              y={rect.y}
              width="3"
              height={rect.height}
              rx="1.5"
              fill={accent}
              fillOpacity="0.8"
            />
            {isClass ? (
              <>
                <text
                  x={rect.x + rect.width / 2}
                  y={rect.y + 19}
                  textAnchor="middle"
                  fontSize="11.5"
                  fontWeight="600"
                  fill="var(--foreground)"
                >
                  {node.label.length > 28
                    ? `${node.label.slice(0, 27).trimEnd()}…`
                    : node.label}
                </text>
                <line
                  x1={rect.x + 1}
                  y1={rect.y + 29}
                  x2={rect.x + rect.width - 1}
                  y2={rect.y + 29}
                  stroke="var(--border)"
                  strokeWidth="1"
                />
                {(node.fields ?? []).map((field, index) => (
                  <text
                    key={`field-${index}`}
                    x={rect.x + 10}
                    y={rect.y + 43 + index * 14}
                    fontSize="10"
                    fill="var(--muted-foreground)"
                  >
                    {field.length > 34 ? `${field.slice(0, 33).trimEnd()}…` : field}
                  </text>
                ))}
                {(node.methods ?? []).map((method, index) => (
                  <text
                    key={`method-${index}`}
                    x={rect.x + 10}
                    y={
                      rect.y +
                      43 +
                      (node.fields?.length ?? 0) * 14 +
                      index * 14
                    }
                    fontSize="10"
                    fill="var(--foreground)"
                  >
                    {method.length > 34
                      ? `${method.slice(0, 33).trimEnd()}…`
                      : method}
                  </text>
                ))}
              </>
            ) : (
              <>
                <text
                  x={rect.x + 14}
                  y={rect.y + 23}
                  fontSize="11.5"
                  fontWeight="600"
                  fill="var(--foreground)"
                >
                  {node.label.length > 24
                    ? `${node.label.slice(0, 23).trimEnd()}…`
                    : node.label}
                </text>
                {node.detail ? (
                  <text
                    x={rect.x + 14}
                    y={rect.y + 39}
                    fontSize="10"
                    fill="var(--muted-2)"
                  >
                    {node.detail.length > 30
                      ? `${node.detail.slice(0, 29).trimEnd()}…`
                      : node.detail}
                  </text>
                ) : (
                  <text
                    x={rect.x + 14}
                    y={rect.y + 39}
                    fontSize="9"
                    letterSpacing="0.08em"
                    fill="var(--muted-2)"
                  >
                    {(node.kind ?? 'service').toUpperCase()}
                  </text>
                )}
              </>
            )}
          </g>
        )
      })}
    </svg>
  )
}

function SequenceDiagram({ diagram }: { diagram: DiagramSpec }) {
  const markerId = `arrow-${useId().replace(/:/g, '')}`
  const count = Math.max(diagram.nodes.length, 1)
  const slot = (WIDTH - PADDING * 2) / count
  const boxWidth = Math.min(132, Math.max(64, slot - 12))
  const height = Math.max(220, 104 + diagram.edges.length * 42)
  const centres = new Map<string, number>()
  diagram.nodes.forEach((node, index) => {
    centres.set(node.id, PADDING + slot * (index + 0.5))
  })

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${height}`}
      role="img"
      aria-label={describe(diagram)}
      className="h-auto w-full"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0 0 L10 5 L0 10 z" fill="var(--muted-2)" />
        </marker>
      </defs>
      {diagram.nodes.map((node) => {
        const x = centres.get(node.id) ?? 0
        return (
          <g key={`participant-${node.id}`}>
            <line
              x1={x}
              y1={62}
              x2={x}
              y2={height - 16}
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            <rect
              x={x - boxWidth / 2}
              y={18}
              width={boxWidth}
              height="36"
              rx="7"
              fill="var(--card)"
              stroke="var(--border)"
              strokeWidth="1"
            />
            <rect
              x={x - boxWidth / 2}
              y={18}
              width={boxWidth}
              height="3"
              rx="1.5"
              fill={nodeAccent(node)}
              fillOpacity="0.8"
            />
            <text
              x={x}
              y={40}
              textAnchor="middle"
              fontSize="11"
              fontWeight="600"
              fill="var(--foreground)"
            >
              {node.label.length > 18
                ? `${node.label.slice(0, 17).trimEnd()}…`
                : node.label}
            </text>
          </g>
        )
      })}
      {diagram.edges.map((edge, index) => {
        const y = 88 + index * 42
        const from = centres.get(edge.from)
        const to = centres.get(edge.to)
        if (from === undefined || to === undefined) return null
        const dashed = edge.style === 'dashed'
        if (from === to) {
          return (
            <g key={`message-${index}`}>
              <path
                d={`M${from} ${y} h26 v20 h-26`}
                fill="none"
                stroke="var(--muted-2)"
                strokeWidth="1.5"
                strokeDasharray={dashed ? '5 4' : undefined}
                markerEnd={`url(#${markerId})`}
              />
              {edgeLabel(edge, from + 44, y + 8, `message-${index}-label`)}
            </g>
          )
        }
        return (
          <g key={`message-${index}`}>
            <line
              x1={from}
              y1={y}
              x2={to}
              y2={y}
              stroke="var(--muted-2)"
              strokeWidth="1.5"
              strokeDasharray={dashed ? '5 4' : undefined}
              markerEnd={`url(#${markerId})`}
            />
            {edgeLabel(edge, (from + to) / 2, y - 7, `message-${index}-label`)}
          </g>
        )
      })}
    </svg>
  )
}

type DiagramCardProps = {
  diagram: DiagramSpec
  className?: string
}

/** Draw one agent diagram with the desktop tokens; data only, no markup. */
export function DiagramCard({ diagram, className }: DiagramCardProps) {
  return (
    <figure
      className={cn(
        'rounded-xl border border-border/70 bg-card px-4 py-3.5',
        className,
      )}
    >
      <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-[13px] leading-5 font-semibold">
          {diagram.title}
        </span>
        <span className="ml-auto font-mono text-[10px] tracking-[0.08em] text-muted-2 uppercase">
          {KIND_LABEL[diagram.kind]}
        </span>
      </figcaption>
      {diagram.kind === 'sequence' ? (
        <SequenceDiagram diagram={diagram} />
      ) : (
        <GraphDiagram diagram={diagram} />
      )}
    </figure>
  )
}
