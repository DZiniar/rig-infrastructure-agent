import type { ObservabilitySpec } from '@rig/shared'
import { Activity } from 'lucide-react'
import { relativeTime } from '@/lib/types'

/** Compact summary of a dashboard saved from chat; the full view is the page. */
export function ObservabilityCard({
  observability,
}: {
  observability: ObservabilitySpec
}) {
  const logs = observability.logs.length
  const panels = observability.panels.length
  const duration = observability.range.to - observability.range.from
  const hours = duration / 3_600_000

  return (
    <section className="rounded-lg border border-border/70 bg-card px-3.5 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border border-ring/25 bg-ring/10 text-ring">
            <Activity className="size-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[12px] leading-4 font-medium">
              {observability.title}
            </p>
            <p className="mt-0.5 font-mono text-[10px] leading-4 text-muted-2">
              {observability.source} · {hours < 24 ? `${hours.toFixed(1)}h` : `${(hours / 24).toFixed(1)}d`} ·{' '}
              {panels} {panels === 1 ? 'panel' : 'panels'} · {logs}{' '}
              {logs === 1 ? 'line' : 'lines'}
            </p>
          </div>
        </div>
        <span className="shrink-0 font-mono text-[10px] text-muted-2">
          {relativeTime(observability.generatedAt)}
        </span>
      </div>
      {observability.panels.length > 0 ? (
        <p className="mt-2 truncate text-[11px] leading-4 text-muted-foreground">
          {observability.panels.map((panel) => panel.title).join(' · ')}
        </p>
      ) : null}
    </section>
  )
}
