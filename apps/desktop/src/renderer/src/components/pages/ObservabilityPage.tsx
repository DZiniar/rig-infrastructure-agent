import { useEffect, useMemo, useState } from 'react'
import type {
  LogLevel,
  ObservabilityLog,
  ObservabilityPanel,
  Project,
  ProjectObservability,
} from '@rig/shared'
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  Search,
  X,
} from 'lucide-react'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { MultiSeriesChart } from '@/components/observability/MultiSeriesChart'
import { Badge } from '@/components/ui/badge'
import { matchObservabilityService } from '@/lib/observability-focus'
import { relativeTime } from '@/lib/types'
import { cn } from '@/lib/utils'
import { PageShell } from './PageShell'

const SPANS = [
  { id: '15m', ms: 15 * 60_000, label: '15m' },
  { id: '1h', ms: 60 * 60_000, label: '1h' },
  { id: '6h', ms: 6 * 60 * 60_000, label: '6h' },
  { id: '24h', ms: 24 * 60 * 60_000, label: '24h' },
  { id: 'all', ms: Number.POSITIVE_INFINITY, label: 'All' },
] as const

type SpanId = (typeof SPANS)[number]['id']

const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error', 'fatal']

const levelTone: Record<LogLevel, string> = {
  debug: 'text-muted-2',
  info: 'text-foreground',
  warn: 'text-warn',
  error: 'text-destructive',
  fatal: 'text-destructive',
}

const levelChip: Record<LogLevel, string> = {
  debug: 'border-border/60 bg-secondary/30 text-muted-2',
  info: 'border-border/60 bg-secondary/30 text-foreground',
  warn: 'border-warn/40 bg-warn/10 text-warn',
  error: 'border-destructive/40 bg-destructive/10 text-destructive',
  fatal: 'border-destructive/40 bg-destructive/10 text-destructive',
}

function spanLabel(from: number, to: number): string {
  const ms = to - from
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  if (ms < 60 * 60_000) return `${Math.round(ms / 60_000)}m`
  if (ms < 24 * 60 * 60_000) return `${(ms / 3_600_000).toFixed(1)}h`
  return `${(ms / 86_400_000).toFixed(1)}d`
}

function timestamp(value: number): string {
  return new Date(value).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function PanelCard({ panel, since }: { panel: ObservabilityPanel; since: number }) {
  const series = panel.series
    .map((line) => ({
      ...line,
      points: line.points.filter((point) => point.t >= since),
    }))
    .filter((line) => line.points.length > 0)

  return (
    <section className="min-w-0 rounded-xl border border-border/70 bg-card">
      <div className="flex items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <h3 className="truncate text-[11px] font-medium tracking-[0.1em] text-muted-foreground uppercase">
            {panel.title}
          </h3>
          <p className="mt-1 font-mono text-[22px] leading-7 font-medium tracking-tight tabular-nums">
            {panel.headline ?? panel.unit}
          </p>
        </div>
        <span
          className={cn(
            'mt-1 size-2 shrink-0 rounded-full',
            panel.status === 'error'
              ? 'bg-destructive'
              : panel.status === 'warn'
                ? 'bg-warn'
                : 'bg-ring shadow-[0_0_8px_var(--ring-glow)]',
          )}
          aria-label={panel.status ?? 'ok'}
        />
      </div>
      <div className="px-3 pb-2">
        <MultiSeriesChart
          series={series}
          kind={panel.kind}
          unit={panel.unit}
          label={`${panel.title} in ${panel.unit}`}
        />
      </div>
      {panel.query || panel.description ? (
        <p className="truncate border-t border-border/40 px-4 py-2 font-mono text-[10px] leading-4 text-muted-2">
          {panel.query ?? panel.description}
        </p>
      ) : null}
    </section>
  )
}

function LogRow({ log }: { log: ObservabilityLog }) {
  const [open, setOpen] = useState(false)
  const labelCount = Object.keys(log.labels ?? {}).length

  return (
    <div className="border-b border-border/40 last:border-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="grid w-full grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-x-3 px-3 py-1.5 text-left transition-colors hover:bg-secondary/30 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
      >
        <span className="font-mono text-[10px] whitespace-nowrap text-muted-2 tabular-nums">
          {timestamp(log.timestamp)}
        </span>
        <span
          className={cn(
            'min-w-[44px] rounded border px-1.5 py-px text-center font-mono text-[9px] uppercase',
            levelChip[log.level],
          )}
        >
          {log.level}
        </span>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {log.service}
          </span>
          <span className="truncate font-mono text-[11px] text-foreground">
            {log.message}
          </span>
        </span>
      </button>
      {open ? (
        <div className="bg-secondary/20 px-3 pt-1 pb-2.5">
          <p className="font-mono text-[11px] break-words whitespace-pre-wrap text-foreground">
            {log.message}
          </p>
          {labelCount > 0 ? (
            <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
              {Object.entries(log.labels ?? {}).map(([key, value]) => (
                <div key={key} className="flex items-baseline gap-1.5">
                  <dt className="font-mono text-[9px] text-muted-2">{key}</dt>
                  <dd className="font-mono text-[10px] text-muted-foreground">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function LogStream({
  logs,
  since,
  service,
  onServiceChange,
}: {
  logs: ObservabilityLog[]
  since: number
  service: string
  onServiceChange: (service: string) => void
}) {
  const [search, setSearch] = useState('')
  const [levels, setLevels] = useState<Set<LogLevel>>(new Set())
  const [newestFirst, setNewestFirst] = useState(true)

  const services = useMemo(
    () =>
      [...new Set(logs.filter((log) => log.timestamp >= since).map((log) => log.service))].sort(),
    [logs, since],
  )

  const windowed = useMemo(
    () => logs.filter((log) => log.timestamp >= since),
    [logs, since],
  )

  const searched = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return windowed.filter((log) => {
      if (service !== 'all' && log.service !== service) return false
      if (!needle) return true
      return `${log.service} ${log.message}`.toLowerCase().includes(needle)
    })
  }, [windowed, service, search])

  const counts = useMemo(() => {
    const result: Record<LogLevel, number> = {
      debug: 0,
      info: 0,
      warn: 0,
      error: 0,
      fatal: 0,
    }
    for (const log of searched) result[log.level] += 1
    return result
  }, [searched])

  const filtered = useMemo(() => {
    const list =
      levels.size === 0 ? searched : searched.filter((log) => levels.has(log.level))
    return newestFirst ? list : [...list].reverse()
  }, [searched, levels, newestFirst])

  const toggleLevel = (level: LogLevel) => {
    setLevels((current) => {
      const next = new Set(current)
      if (next.has(level)) next.delete(level)
      else next.add(level)
      return next
    })
  }

  return (
    <section className="rounded-xl border border-border/70 bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/50 px-3 py-2.5">
        <div className="relative min-w-[180px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-2"
            aria-hidden="true"
          />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search message or service"
            aria-label="Search log lines"
            className="h-8 w-full rounded-md border border-border bg-field pr-2 pl-7 font-mono text-[11px] text-foreground placeholder:text-muted-2 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
          />
        </div>
        <select
          value={service}
          onChange={(event) => onServiceChange(event.target.value)}
          aria-label="Filter by service"
          className="h-8 max-w-[180px] rounded-md border border-border bg-field px-2 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        >
          <option value="all">All services</option>
          {services.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setNewestFirst((value) => !value)}
          className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-field px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        >
          {newestFirst ? (
            <ChevronDown className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronUp className="size-3.5" aria-hidden="true" />
          )}
          {newestFirst ? 'Newest' : 'Oldest'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-border/50 px-3 py-2">
        {LEVELS.map((level) => {
          const active = levels.has(level)
          return (
            <button
              key={level}
              type="button"
              aria-pressed={active}
              onClick={() => toggleLevel(level)}
              className={cn(
                'rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase transition-opacity focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none',
                levelChip[level],
                active ? 'opacity-100 ring-1 ring-current' : 'opacity-70',
              )}
            >
              {level} {counts[level]}
            </button>
          )
        })}
        <span className="ml-auto font-mono text-[10px] text-muted-2" aria-live="polite">
          {filtered.length} of {windowed.length} lines
        </span>
      </div>

      {filtered.length === 0 ? (
        <p className="px-3 py-8 text-center text-[12px] text-muted-2">
          No log lines match these filters.
        </p>
      ) : (
        <div className="max-h-[520px] overflow-auto">
          {filtered.map((log, index) => (
            <LogRow key={`${log.timestamp}-${index}`} log={log} />
          ))}
        </div>
      )}
    </section>
  )
}

function AlertList({ spec }: { spec: ProjectObservability['observability'] }) {
  if (!spec.alerts || spec.alerts.length === 0) return null
  return (
    <section className="rounded-xl border border-border/70 bg-card p-4">
      <div className="flex items-center gap-2">
        <Info className="size-3.5 text-muted-2" aria-hidden="true" />
        <h2 className="text-[13px] leading-5 font-semibold">Alerts</h2>
      </div>
      <div className="mt-3 space-y-1.5">
        {spec.alerts.map((alert, index) => {
          const Icon =
            alert.level === 'critical'
              ? AlertTriangle
              : alert.level === 'warn'
                ? AlertTriangle
                : Check
          return (
            <div
              key={`${alert.at}-${index}`}
              className="flex items-start gap-2.5 rounded-md border border-border/50 bg-secondary/30 px-2.5 py-2"
            >
              <Icon
                className={cn(
                  'mt-0.5 size-3.5 shrink-0',
                  alert.level === 'critical'
                    ? 'text-destructive'
                    : alert.level === 'warn'
                      ? 'text-warn'
                      : 'text-ring',
                )}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <p className="text-[12px] leading-4 font-medium">{alert.title}</p>
                {alert.detail ? (
                  <p className="truncate text-[10px] leading-4 text-muted-2">
                    {alert.detail}
                  </p>
                ) : null}
              </div>
              <Badge
                variant={
                  alert.level === 'critical'
                    ? 'danger'
                    : alert.level === 'warn'
                      ? 'warning'
                      : 'success'
                }
              >
                {alert.level}
              </Badge>
              <span className="shrink-0 font-mono text-[10px] text-muted-2">
                {timestamp(alert.at)}
              </span>
            </div>
          )
        })}
      </div>
    </section>
  )
}

/** A service the user opened from a diagram node or elsewhere. */
export type ObservabilityFocus = {
  service: string
  /** Changes on every request, so opening the same service twice re-applies. */
  nonce: number
}

export function ObservabilityPage({
  project,
  onCreateProject,
  focus,
}: {
  project: Project | null
  onCreateProject?: () => void
  focus?: ObservabilityFocus | null
}) {
  const [dashboards, setDashboards] = useState<ProjectObservability[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [span, setSpan] = useState<SpanId>('all')
  const [service, setService] = useState('all')

  useEffect(() => {
    if (!project) {
      setDashboards([])
      setSelectedId(null)
      setService('all')
      return
    }
    setService('all')
    let cancelled = false
    void window.rig
      .getProjectObservability(project.id)
      .then((list) => {
        if (cancelled) return
        setDashboards(list)
        setSelectedId((current) =>
          current && list.some((entry) => entry.observability.id === current)
            ? current
            : (list[0]?.observability.id ?? null),
        )
      })
      .catch((error: unknown) => {
        console.error('Could not load the project observability', error)
      })
    return () => {
      cancelled = true
    }
  }, [project?.id])

  const current =
    dashboards.find((entry) => entry.observability.id === selectedId) ?? dashboards[0] ?? null
  const spec = current?.observability ?? null

  const services = useMemo(
    () =>
      spec
        ? [...new Set(spec.logs.map((log) => log.service))].sort((a, b) =>
            a.localeCompare(b),
          )
        : [],
    [spec],
  )
  // A diagram node names a service; resolve it against the saved log services
  // and filter the stream. The snapshot may still be loading, so the effect
  // re-runs when the resolved name appears.
  const focusedService = focus
    ? matchObservabilityService(focus.service, services)
    : null
  const focusNonce = focus?.nonce ?? null
  useEffect(() => {
    if (focusNonce === null) return
    setService(focusedService ?? 'all')
  }, [focusNonce, focusedService])

  if (!project) {
    return (
      <PageShell title="Observability" project={null}>
        <div className="flex min-h-[380px]">
          <ProjectEmptyState onCreate={onCreateProject} />
        </div>
      </PageShell>
    )
  }

  const spanMs = SPANS.find((entry) => entry.id === span)?.ms ?? Number.POSITIVE_INFINITY
  const since = spec ? Math.max(spec.range.from, spec.range.to - spanMs) : 0
  const visibleLogs = spec ? spec.logs.filter((log) => log.timestamp >= since) : []

  return (
    <PageShell
      title="Observability"
      project={project}
      badge={spec ? 'Live' : null}
      actions={
        spec ? (
          <div className="flex flex-wrap items-center gap-2">
            {dashboards.length > 1 ? (
              <select
                aria-label="Select dashboard"
                value={spec.id}
                onChange={(event) => setSelectedId(event.target.value)}
                className="h-8 max-w-[220px] rounded-md border border-border bg-card px-2 text-[12px] text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
              >
                {dashboards.map((entry, index) => (
                  <option key={entry.observability.id} value={entry.observability.id}>
                    {index + 1}. {entry.observability.title}
                  </option>
                ))}
              </select>
            ) : null}
            <div className="flex items-center rounded-md border border-border bg-card p-0.5">
              {SPANS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => setSpan(entry.id)}
                  aria-pressed={span === entry.id}
                  className={cn(
                    'rounded px-2 py-1 font-mono text-[10px] transition-colors focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none',
                    span === entry.id
                      ? 'bg-ring/15 text-foreground'
                      : 'text-muted-2 hover:text-foreground',
                  )}
                >
                  {entry.label}
                </button>
              ))}
            </div>
            <span className="font-mono text-[10px] text-muted-2">
              {relativeTime(current?.createdAt ?? spec.generatedAt)}
            </span>
          </div>
        ) : undefined
      }
    >
      {!spec ? (
        <div className="rounded-xl border border-dashed border-border/70 bg-card/40 px-4 py-5">
          <p className="text-[12px] leading-5 text-muted-foreground">
            Nothing saved yet. Ask the agent to scan logs and metrics — for
            example “check checkout-api errors for the last hour and save a
            dashboard” — and the snapshot appears here. Docker logs, Loki and
            Prometheus are read only when the project enables them.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="min-w-0">
            <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
              {spec.source} · {spanLabel(spec.range.from, spec.range.to)}
            </p>
            <h2 className="mt-1 truncate text-[22px] leading-7 font-semibold tracking-tight">
              {spec.title}
            </h2>
            <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
              {spec.description ??
                `${spec.panels.length} panels and ${spec.logs.length} saved log lines from ${new Date(spec.range.from).toLocaleString()} to ${new Date(spec.range.to).toLocaleString()}.`}
            </p>
          </div>

          {focus ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-ring/30 bg-ring/5 px-3 py-2 text-[12px] leading-5">
              <Activity className="size-3.5 shrink-0 text-ring" aria-hidden="true" />
              {focusedService ? (
                <span className="text-muted-foreground">
                  Log stream filtered to{' '}
                  <span className="font-mono text-foreground">
                    {focusedService}
                  </span>
                </span>
              ) : (
                <span className="text-muted-foreground">
                  No saved logs for{' '}
                  <span className="font-mono text-foreground">
                    {focus.service}
                  </span>{' '}
                  in this snapshot yet
                </span>
              )}
              <button
                type="button"
                onClick={() => setService('all')}
                className="ml-auto inline-flex items-center gap-1 rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10px] text-muted-2 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
              >
                {focusedService ? (
                  <X className="size-3" aria-hidden="true" />
                ) : null}
                Show all services
              </button>
            </div>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-2">
            {spec.panels.map((panel) => (
              <PanelCard key={panel.id} panel={panel} since={since} />
            ))}
          </div>

          <AlertList spec={spec} />

          <div>
            <div className="mb-2 flex items-center gap-2">
              <Activity className="size-3.5 text-muted-2" aria-hidden="true" />
              <h2 className="text-[13px] leading-5 font-semibold">Log stream</h2>
              <span className="font-mono text-[10px] text-muted-2">
                {visibleLogs.length} in range
              </span>
            </div>
            <LogStream
              logs={spec.logs}
              since={since}
              service={service}
              onServiceChange={setService}
            />
          </div>
        </div>
      )}
    </PageShell>
  )
}
