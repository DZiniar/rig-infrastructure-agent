import { useId } from 'react'
import { cn } from '@/lib/utils'

const tones = {
  accent: { stroke: 'var(--chart-accent)', fill: 'var(--chart-accent-fill)' },
  warn: { stroke: 'var(--chart-warn)', fill: 'var(--chart-warn-fill)' },
  danger: { stroke: 'var(--chart-danger)', fill: 'var(--chart-danger-fill)' },
} as const

type SparklineProps = {
  data: number[]
  tone?: keyof typeof tones
  className?: string
  label: string
}

/** Small dependency-free trend line for the mock observability panels. */
export function Sparkline({
  data,
  tone = 'accent',
  className,
  label,
}: SparklineProps) {
  const gradientId = useId().replace(/:/g, '')
  const width = 240
  const height = 56
  const padding = 4
  const min = Math.min(...data)
  const max = Math.max(...data)
  const span = max - min || 1

  const points = data.map((value, index) => {
    const x =
      padding + (index / Math.max(data.length - 1, 1)) * (width - padding * 2)
    const y =
      height -
      padding -
      ((value - min) / span) * (height - padding * 2)
    return [x, y] as const
  })

  const line = points
    .map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`)
    .join(' ')
  const area = `${line} L${(width - padding).toFixed(2)},${height} L${padding},${height} Z`
  const colors = tones[tone]

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      className={cn('h-14 w-full', className)}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={colors.fill} />
          <stop offset="100%" stopColor="transparent" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      <path
        d={line}
        fill="none"
        stroke={colors.stroke}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
