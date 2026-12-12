import { cn } from '@/lib/utils'
import { compactNumber } from '@/lib/types'
import { contextUsage, type ContextLevel } from '@/lib/context'

const LEVEL: Record<ContextLevel, { bar: string; value: string }> = {
  ok: { bar: 'bg-ring', value: 'text-muted-foreground' },
  warn: { bar: 'bg-warn', value: 'text-warn' },
  danger: { bar: 'bg-destructive', value: 'text-destructive' },
}

type ContextMeterProps = {
  used: number
  limit?: number
  className?: string
}

/**
 * How full the model's context window is. The numbers come from the last
 * finished run: its input already covered the thread, its output joins the
 * next prompt. Warns before the agent starts dropping history.
 */
export function ContextMeter({ used, limit, className }: ContextMeterProps) {
  const usage = contextUsage(used, limit)
  const tone = LEVEL[usage.level]

  return (
    <div
      role="meter"
      aria-label="Context window"
      aria-valuemin={0}
      aria-valuemax={usage.limit}
      aria-valuenow={usage.used}
      aria-valuetext={`${compactNumber(usage.used)} of ${compactNumber(
        usage.limit,
      )} tokens used`}
      title={`Context window: ${usage.used.toLocaleString('en')} of ${usage.limit.toLocaleString(
        'en',
      )} tokens used (${usage.percent.toFixed(1)}%). ${usage.remaining.toLocaleString(
        'en',
      )} tokens left.`}
      className={cn(
        'flex shrink-0 items-center gap-2 font-mono text-[11px]',
        className,
      )}
    >
      <span className="hidden text-muted-foreground sm:inline">Context</span>
      <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-secondary md:block">
        <span
          className={cn(
            'block h-full rounded-full transition-[width] duration-300',
            tone.bar,
          )}
          style={{ width: `${usage.percent}%` }}
        />
      </span>
      <span className={cn('tabular-nums', tone.value)}>
        {usage.percent.toFixed(0)}%
      </span>
      <span className="hidden text-muted-foreground lg:inline">
        {compactNumber(usage.used)} / {compactNumber(usage.limit)}
      </span>
    </div>
  )
}
