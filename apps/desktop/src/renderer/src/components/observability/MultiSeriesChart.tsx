import type { ObservabilitySeries } from '@rig/shared'

const WIDTH = 640
const HEIGHT = 200
const MARGIN = { top: 12, right: 14, bottom: 28, left: 48 }
const PLOT_WIDTH = WIDTH - MARGIN.left - MARGIN.right
const PLOT_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom

const FALLBACK_COLOR = { stroke: 'var(--chart-accent)', opacity: 1 }

const COLORS = [
  { stroke: 'var(--chart-accent)', opacity: 1 },
  { stroke: 'var(--chart-warn)', opacity: 1 },
  { stroke: 'var(--chart-danger)', opacity: 1 },
  { stroke: 'var(--chart-accent)', opacity: 0.55 },
  { stroke: 'var(--chart-warn)', opacity: 0.55 },
  { stroke: 'var(--chart-danger)', opacity: 0.55 },
]

function compact(value: number): string {
  const magnitude = Math.abs(value)
  if (magnitude >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`
  if (magnitude >= 10_000) return `${Number((value / 1_000).toFixed(1))}k`
  return String(Number(value.toFixed(2)))
}

function clock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
}

type MultiSeriesChartProps = {
  series: ObservabilitySeries[]
  kind: 'line' | 'area' | 'bar'
  unit: string
  label: string
}

/** Dependency-free multi-series chart; all values are data from the agent. */
export function MultiSeriesChart({
  series,
  kind,
  unit,
  label,
}: MultiSeriesChartProps) {
  const points = series.flatMap((line) => line.points)
  if (points.length === 0) {
    return (
      <p className="py-8 text-center text-[11px] text-muted-2">No data in range.</p>
    )
  }

  const minT = Math.min(...points.map((point) => point.t))
  const maxT = Math.max(...points.map((point) => point.t))
  const values = points.map((point) => point.v)
  let minV = Math.min(...values)
  let maxV = Math.max(...values)
  if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
    minV = 0
    maxV = 1
  }
  if (maxV === minV) {
    const bump = Math.abs(maxV) * 0.1 || 1
    minV -= bump
    maxV += bump
  }
  const pad = (maxV - minV) * 0.1
  minV -= pad
  maxV += pad

  const spanT = maxT - minT || 1
  const x = (timestamp: number) =>
    MARGIN.left + ((timestamp - minT) / spanT) * PLOT_WIDTH
  const y = (value: number) =>
    MARGIN.top + PLOT_HEIGHT - ((value - minV) / (maxV - minV)) * PLOT_HEIGHT

  const grid = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    ratio,
    value: minV + ratio * (maxV - minV),
    y: MARGIN.top + PLOT_HEIGHT - ratio * PLOT_HEIGHT,
  }))

  return (
    <div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={label}
        className="h-auto w-full"
        preserveAspectRatio="none"
      >
        {grid.map((line) => (
          <g key={line.ratio}>
            <line
              x1={MARGIN.left}
              x2={WIDTH - MARGIN.right}
              y1={line.y}
              y2={line.y}
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray={line.ratio === 0 ? undefined : '3 4'}
            />
            <text
              x={MARGIN.left - 6}
              y={line.y + 3}
              textAnchor="end"
              fontSize="9"
              fill="var(--muted-2)"
              fontFamily="var(--font-mono)"
            >
              {compact(line.value)}
            </text>
          </g>
        ))}
        <text
          x={MARGIN.left}
          y={HEIGHT - 8}
          fontSize="9"
          fill="var(--muted-2)"
          fontFamily="var(--font-mono)"
        >
          {clock(minT)}
        </text>
        <text
          x={WIDTH - MARGIN.right}
          y={HEIGHT - 8}
          textAnchor="end"
          fontSize="9"
          fill="var(--muted-2)"
          fontFamily="var(--font-mono)"
        >
          {clock(maxT)}
        </text>

        {series.map((line, seriesIndex) => {
          const color = COLORS[seriesIndex % COLORS.length] ?? FALLBACK_COLOR
          const baseline = Math.max(minV, Math.min(maxV, 0))
          if (kind === 'bar') {
            const width = Math.max(
              1,
              PLOT_WIDTH / Math.max(points.length / series.length, 1) /
                series.length,
            )
            return (
              <g key={line.name} opacity={color.opacity}>
                {line.points.map((point) => (
                  <rect
                    key={`${line.name}-${point.t}`}
                    x={x(point.t) - width / 2}
                    y={Math.min(y(point.v), y(baseline))}
                    width={width}
                    height={Math.max(1, Math.abs(y(point.v) - y(baseline)))}
                    fill={color.stroke}
                    rx="1"
                  >
                    <title>{`${line.name} · ${clock(point.t)}: ${compact(point.v)} ${unit}`}</title>
                  </rect>
                ))}
              </g>
            )
          }
          const path = line.points
            .map(
              (point, index) =>
                `${index === 0 ? 'M' : 'L'}${x(point.t).toFixed(2)},${y(point.v).toFixed(2)}`,
            )
            .join(' ')
          const area = `${path} L${x(line.points[line.points.length - 1]?.t ?? maxT).toFixed(2)},${MARGIN.top + PLOT_HEIGHT} L${x(line.points[0]?.t ?? minT).toFixed(2)},${MARGIN.top + PLOT_HEIGHT} Z`
          return (
            <g key={line.name} opacity={color.opacity}>
              {kind === 'area' ? (
                <path d={area} fill={color.stroke} opacity="0.12" />
              ) : null}
              <path
                d={path}
                fill="none"
                stroke={color.stroke}
                strokeWidth="1.6"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
              {line.points.length === 1 ? (
                <circle
                  cx={x(line.points[0]?.t ?? minT)}
                  cy={y(line.points[0]?.v ?? minV)}
                  r="2.5"
                  fill={color.stroke}
                />
              ) : null}
            </g>
          )
        })}
      </svg>
      <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
        {series.map((line, index) => (
          <li
            key={line.name}
            className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted-foreground"
          >
            <span
              className="size-1.5 shrink-0 rounded-full"
              style={{
                background: COLORS[index % COLORS.length]?.stroke,
                opacity: COLORS[index % COLORS.length]?.opacity,
              }}
            />
            <span className="truncate">{line.name}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
