import type { ChartKind, ChartSpec } from '@rig/shared'
import { relativeTime } from '@/lib/types'
import { cn } from '@/lib/utils'

const WIDTH = 640
const HEIGHT = 224
const MARGIN = { top: 16, right: 18, bottom: 44, left: 54 }
const PLOT_WIDTH = WIDTH - MARGIN.left - MARGIN.right
const PLOT_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom
const PLOT_BOTTOM = MARGIN.top + PLOT_HEIGHT

const KIND_LABEL: Record<ChartKind, string> = {
  bar: 'bar',
  line: 'line',
  area: 'area',
  pie: 'pie',
}

const PIE_COLORS = [
  'var(--chart-accent)',
  'var(--chart-warn)',
  'var(--chart-danger)',
  'var(--chart-accent)',
  'var(--chart-warn)',
  'var(--chart-danger)',
]
const PIE_OPACITY = [0.9, 0.9, 0.9, 0.55, 0.55, 0.55]

function number(value: number): string {
  const magnitude = Math.abs(value)
  if (magnitude >= 1_000_000) return `${trim(value / 1_000_000)}M`
  if (magnitude >= 10_000) return `${trim(value / 1_000)}k`
  return trim(value)
}

function trim(value: number): string {
  if (Number.isInteger(value)) return String(value)
  return String(Number(value.toFixed(2)))
}

function step(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1
  const exponent = Math.floor(Math.log10(raw))
  const magnitude = 10 ** exponent
  const fraction = raw / magnitude
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return nice * magnitude
}

function describe(chart: ChartSpec): string {
  if (chart.description?.trim()) return chart.description.trim()
  const values = chart.points
    .map((point) => `${point.label}: ${number(point.value)}`)
    .join('; ')
  return `${KIND_LABEL[chart.kind]} chart titled "${chart.title}" in ${chart.unit}. ${values}.`
}

function pieSlice(
  cx: number,
  cy: number,
  radius: number,
  start: number,
  end: number,
): string {
  if (end - start >= Math.PI * 2 - 0.0001) {
    return `M${cx - radius} ${cy} A${radius} ${radius} 0 1 1 ${cx + radius} ${cy} A${radius} ${radius} 0 1 1 ${cx - radius} ${cy} Z`
  }
  const x1 = cx + radius * Math.cos(start)
  const y1 = cy + radius * Math.sin(start)
  const x2 = cx + radius * Math.cos(end)
  const y2 = cy + radius * Math.sin(end)
  const large = end - start > Math.PI ? 1 : 0
  return `M${cx} ${cy} L${x1.toFixed(2)} ${y1.toFixed(2)} A${radius} ${radius} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`
}

type ChartCardProps = {
  chart: ChartSpec
  /** When the agent saved this chart, shown so older snapshots stay distinguishable. */
  createdAt?: number
  className?: string
}

/** Draw one agent chart with the desktop tokens; data only, no markup. */
export function ChartCard({ chart, createdAt, className }: ChartCardProps) {
  const isPie = chart.kind === 'pie'
  const values = chart.points.map((point) => point.value)
  const rawMax = Math.max(0, ...values)
  const rawMin = Math.min(0, ...values)
  const rawSpan = rawMax - rawMin || 1
  const tickStep = step(rawSpan / 4)
  const min = Math.floor(rawMin / tickStep) * tickStep
  const max = Math.ceil(rawMax / tickStep) * tickStep || min + tickStep
  const span = max - min
  const ticks = Math.max(1, Math.round(span / tickStep))
  const yFor = (value: number) =>
    MARGIN.top + ((max - value) / span) * PLOT_HEIGHT
  const baseline = yFor(0)
  const slot = PLOT_WIDTH / chart.points.length
  const barWidth = Math.min(46, slot * 0.58)
  const xFor = (index: number) => MARGIN.left + slot * (index + 0.5)

  const grid = Array.from({ length: ticks + 1 }, (_, index) => {
    const value = min + (span * index) / ticks
    const y = yFor(value)
    return (
      <g key={`grid-${index}`}>
        <line
          x1={MARGIN.left}
          y1={y}
          x2={MARGIN.left + PLOT_WIDTH}
          y2={y}
          stroke="var(--border)"
          strokeWidth="1"
        />
        <text
          x={MARGIN.left - 10}
          y={y}
          textAnchor="end"
          dominantBaseline="middle"
          fontSize="10.5"
          fill="var(--muted-2)"
        >
          {number(value)}
        </text>
      </g>
    )
  })

  // Rotate only when the labels would collide; short labels read better flat.
  const longestLabel = Math.max(
    0,
    ...chart.points.map((point) => Math.min(point.label.length, 18)),
  )
  const rotate = longestLabel * 6 > slot - 6
  const labels = chart.points.map((point, index) => {
    const x = xFor(index)
    return (
      <text
        key={`label-${index}`}
        x={x}
        y={PLOT_BOTTOM + 18}
        textAnchor={rotate ? 'end' : 'middle'}
        fontSize="10.5"
        fill="var(--muted-foreground)"
        transform={rotate ? `rotate(-26 ${x} ${PLOT_BOTTOM + 18})` : undefined}
      >
        {point.label.length > 18
          ? `${point.label.slice(0, 17).trimEnd()}…`
          : point.label}
      </text>
    )
  })

  let marks
  if (isPie) {
    const total = values.reduce((sum, value) => sum + Math.max(0, value), 0)
    const cx = 176
    const cy = HEIGHT / 2
    const radius = 86
    let angle = -Math.PI / 2
    marks = chart.points.map((point, index) => {
      const portion = total > 0 ? Math.max(0, point.value) / total : 0
      const start = angle
      const end = angle + portion * Math.PI * 2
      angle = end
      return (
        <path
          key={`slice-${index}`}
          d={pieSlice(cx, cy, radius, start, end)}
          fill={PIE_COLORS[index % PIE_COLORS.length]}
          fillOpacity={PIE_OPACITY[index % PIE_OPACITY.length]}
          stroke="var(--card)"
          strokeWidth="2"
        />
      )
    })
  } else {
    const points = chart.points.map((point, index) => ({
      x: xFor(index),
      y: yFor(point.value),
    }))
    const path = points
      .map(
        (point, index) =>
          `${index === 0 ? 'M' : 'L'}${point.x.toFixed(2)} ${point.y.toFixed(2)}`,
      )
      .join(' ')
    if (chart.kind === 'line' || chart.kind === 'area') {
      const areaPath =
        points.length > 0
          ? `${path} L${points[points.length - 1]!.x.toFixed(2)} ${baseline.toFixed(2)} L${points[0]!.x.toFixed(2)} ${baseline.toFixed(2)} Z`
          : ''
      marks = (
        <>
          {chart.kind === 'area' ? (
            <path d={areaPath} fill="var(--chart-accent-fill)" stroke="none" />
          ) : null}
          <path
            d={path}
            fill="none"
            stroke="var(--chart-accent)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {points.map((point, index) => (
            <circle
              key={`point-${index}`}
              cx={point.x}
              cy={point.y}
              r="3.5"
              fill="var(--chart-accent)"
              stroke="var(--card)"
              strokeWidth="2"
            />
          ))}
        </>
      )
    } else {
      marks = chart.points.map((point, index) => {
        const x = xFor(index)
        const valueY = yFor(point.value)
        const top = Math.min(valueY, baseline)
        return (
          <rect
            key={`bar-${index}`}
            x={x - barWidth / 2}
            y={top}
            width={barWidth}
            height={Math.max(1, Math.abs(valueY - baseline))}
            rx="3"
            fill={
              point.value < 0 ? 'var(--chart-danger)' : 'var(--chart-accent)'
            }
            fillOpacity="0.85"
          />
        )
      })
    }
  }

  let legend = null
  if (isPie) {
    const total = values.reduce((sum, value) => sum + Math.max(0, value), 0)
    const columns = chart.points.length > 7 ? 2 : 1
    const perColumn = Math.ceil(chart.points.length / columns)
    const rowHeight = Math.min(22, 178 / Math.max(perColumn, 1))
    legend = chart.points.map((point, index) => {
      const share = total > 0 ? (Math.max(0, point.value) / total) * 100 : 0
      const column = Math.floor(index / perColumn)
      const row = index % perColumn
      const x = columns === 1 ? 330 : 326 + column * 156
      const width = columns === 1 ? WIDTH - MARGIN.right - x : 142
      const labelWidth = columns === 1 ? 22 : 14
      return (
        <g
          key={`legend-${index}`}
          transform={`translate(${x} ${26 + row * rowHeight})`}
        >
          <rect
            width="10"
            height="10"
            rx="2"
            fill={PIE_COLORS[index % PIE_COLORS.length]}
            fillOpacity={PIE_OPACITY[index % PIE_OPACITY.length]}
          />
          <text x="16" y="9" fontSize="10.5" fill="var(--foreground)">
            {point.label.length > labelWidth
              ? `${point.label.slice(0, labelWidth - 1).trimEnd()}…`
              : point.label}
          </text>
          <text
            x={width}
            y="9"
            textAnchor="end"
            fontSize="10.5"
            fill="var(--muted-2)"
          >
            {`${number(point.value)} ${chart.unit} · ${share.toFixed(0)}%`}
          </text>
        </g>
      )
    })
  }

  return (
    <figure
      className={cn(
        'rounded-xl border border-border/70 bg-card px-4 py-3.5',
        className,
      )}
    >
      <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-[13px] leading-5 font-semibold">
          {chart.title}
        </span>
        <span className="font-mono text-[11px] text-muted-2">{chart.unit}</span>
        <span className="ml-auto font-mono text-[10px] tracking-[0.08em] text-muted-2 uppercase">
          {createdAt !== undefined ? `${relativeTime(createdAt)} · ` : null}
          {KIND_LABEL[chart.kind]}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={describe(chart)}
        className="h-auto w-full"
      >
        {isPie ? (
          <>
            {marks}
            {legend}
          </>
        ) : (
          <>
            {grid}
            <line
              x1={MARGIN.left}
              y1={baseline}
              x2={MARGIN.left + PLOT_WIDTH}
              y2={baseline}
              stroke="var(--muted-2)"
              strokeWidth="1"
            />
            {marks}
            {labels}
          </>
        )}
      </svg>
    </figure>
  )
}
