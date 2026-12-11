import { useId } from 'react'
import type { DiagramNode, DiagramSpec } from '@rig/shared'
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

const KIND_LABEL: Record<DiagramSpec['kind'], string> = {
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

function nodeAccent(node: DiagramNode): string {
  return NODE_ACCENT[node.kind ?? 'service']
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
}: {
  edge: LayoutEdge
  markerId: string
}) {
  return (
    <g>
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

function GraphDiagram({ diagram }: { diagram: DiagramSpec }) {
  const markerId = `arrow-${useId().replace(/:/g, '')}`
  const layout = layoutGraph(diagram)

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={describeDiagram(diagram)}
      className="h-auto w-full"
    >
      <defs>
        <ArrowMarker id={markerId} />
      </defs>
      {layout.edges.map((edge, index) => (
        <GraphEdge key={`edge-${edge.from}-${edge.to}-${index}`} edge={edge} markerId={markerId} />
      ))}
      {layout.nodes.map((node) => (
        <g key={`node-${node.id}`}>
          {diagram.kind === 'class' ? (
            <ClassNode node={node} />
          ) : (
            <FlowNode node={node} />
          )}
        </g>
      ))}
    </svg>
  )
}

function SequenceMessageLine({
  message,
  markerId,
}: {
  message: SequenceMessage
  markerId: string
}) {
  if (message.self) {
    return (
      <g>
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
    <g>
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

function SequenceDiagram({ diagram }: { diagram: DiagramSpec }) {
  const markerId = `arrow-${useId().replace(/:/g, '')}`
  const layout = layoutSequence(diagram)
  const headerTop = 14
  const headerHeight = 40
  const footerTop = layout.height - 30 - 10

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="img"
      aria-label={describeDiagram(diagram)}
      className="h-auto w-full"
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
          />
        </g>
      ))}
      {layout.messages.map((message, index) => (
        <SequenceMessageLine
          key={`message-${index}`}
          message={message}
          markerId={markerId}
        />
      ))}
      {layout.participants.map((participant) => (
        <g key={`participant-${participant.id}`}>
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
          <rect
            x={participant.x - participant.width / 2}
            y={footerTop}
            width={participant.width}
            height="30"
            rx="7"
            fill="var(--card)"
            stroke="var(--border)"
            strokeWidth="1"
          />
          <text
            x={participant.x}
            y={footerTop + 16}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize="10.5"
            fill="var(--muted-foreground)"
          >
            {participant.label}
          </text>
        </g>
      ))}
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
      <figcaption className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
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
