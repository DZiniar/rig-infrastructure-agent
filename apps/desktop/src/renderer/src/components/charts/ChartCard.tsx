import type { ChartSpec } from '@rig/shared'
import { cn } from '@/lib/utils'

const WIDTH = 640
const HEIGHT = 224
const MARGIN = { top: 16, right: 18, bottom: 44, left: 54 }
const PLOT_WIDTH = WIDTH - MARGIN.left - MARGIN.right
const PLOT_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom
const PLOT_BOTTOM = MARGIN.top + PLOT_HEIGHT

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
  const nice =
    fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return nice * magnitude
}

function describe(chart: ChartSpec): string {
  if (chart.description?.trim()) return chart.description.trim()
  const values = chart.points
    .map((point) => `${point.label}: ${number(point.value)}`)
    .join('; ')
  return `${chart.kind === 'line' ? 'Line' : 'Bar'} chart titled "${chart.title}" in ${chart.unit}. ${values}.`
}

type ChartCardProps = {
  chart: ChartSpec
  className?: string
}

/** Draw one agent chart with the desktop tokens; data only, no markup. */
export function ChartCard({ chart, className }: ChartCardProps) {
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

  const rotate = chart.points.length > 6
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
  if (chart.kind === 'line') {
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
    marks = (
      <>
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
            point.value < 0
              ? 'var(--chart-danger)'
              : 'var(--chart-accent)'
          }
          fillOpacity="0.85"
        />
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
          {chart.kind}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={describe(chart)}
        className="h-auto w-full"
      >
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
      </svg>
    </figure>
  )
}
