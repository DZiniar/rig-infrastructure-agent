import type { StatsSpec } from '@rig/shared'
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import { relativeTime } from '@/lib/types'
import { cn } from '@/lib/utils'

function describe(stats: StatsSpec): string {
  if (stats.description?.trim()) return stats.description.trim()
  const values = stats.items
    .map((item) => `${item.label}: ${item.value}`)
    .join('; ')
  return `Metric tiles${stats.title ? ` titled "${stats.title}"` : ''}. ${values}.`
}

function columns(count: number): string {
  if (count >= 4) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'
  if (count === 3) return 'grid-cols-1 sm:grid-cols-3'
  if (count === 2) return 'grid-cols-1 sm:grid-cols-2'
  return 'grid-cols-1'
}

type StatsCardProps = {
  stats: StatsSpec
  /** When the agent saved this group, shown so older snapshots stay distinguishable. */
  createdAt?: number
  className?: string
}

/** One agent-written group of headline metric tiles. */
export function StatsCard({ stats, createdAt, className }: StatsCardProps) {
  return (
    <figure
      className={cn(
        'rounded-xl border border-border/70 bg-card px-4 py-3.5',
        className,
      )}
      aria-label={describe(stats)}
    >
      {stats.title || createdAt !== undefined ? (
        <figcaption className="mb-2.5 flex items-baseline justify-between gap-2">
          <span className="min-w-0 text-[13px] leading-5 font-semibold">
            {stats.title}
          </span>
          {createdAt !== undefined ? (
            <span className="shrink-0 font-mono text-[10px] tracking-[0.08em] text-muted-2 uppercase">
              {relativeTime(createdAt)}
            </span>
          ) : null}
        </figcaption>
      ) : null}
      <div className={cn('grid gap-2.5', columns(stats.items.length))}>
        {stats.items.map((item, index) => (
          <div
            key={`${item.label}-${index}`}
            className="rounded-lg border border-border/60 bg-secondary/30 px-3 py-2.5"
          >
            <div className="text-[10px] leading-4 font-medium tracking-[0.1em] text-muted-2 uppercase">
              {item.label}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span
                className={cn(
                  'font-mono leading-7 font-medium tracking-tight tabular-nums',
                  item.value.length > 12 ? 'text-[18px]' : 'text-[24px]',
                )}
              >
                {item.value}
              </span>
              {item.change ? (
                <span
                  className={cn(
                    'flex items-center gap-0.5 font-mono text-[11px]',
                    item.trend === 'up'
                      ? 'text-warn'
                      : item.trend === 'down'
                        ? 'text-ring'
                        : 'text-muted-2',
                  )}
                >
                  {item.trend === 'up' ? (
                    <ArrowUpRight className="size-3" />
                  ) : item.trend === 'down' ? (
                    <ArrowDownRight className="size-3" />
                  ) : item.trend === 'flat' ? (
                    <Minus className="size-3" />
                  ) : null}
                  {item.change}
                </span>
              ) : null}
            </div>
            {item.hint ? (
              <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                {item.hint}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </figure>
  )
}
