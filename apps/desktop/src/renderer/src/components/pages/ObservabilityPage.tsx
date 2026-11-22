import type { Project } from '@rig/shared'
import { Activity, AlertTriangle, Check, Info, Radio } from 'lucide-react'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { PageShell } from './PageShell'
import { Sparkline } from './Sparkline'

const panels = [
  {
    id: 'requests',
    label: 'Request rate',
    value: '12.8k rpm',
    change: '+4.2% vs yesterday',
    tone: 'accent' as const,
    data: [
      8.4, 8.1, 7.6, 7.2, 7.9, 9.6, 10.8, 11.4, 11.9, 11.2, 10.6, 11.1, 12.4,
      12.8, 12.1, 11.7, 12.0, 12.6, 13.1, 12.9, 12.4, 13.2, 13.8, 12.8,
    ],
  },
  {
    id: 'latency',
    label: 'p95 latency',
    value: '182 ms',
    change: '+18 ms peak at 14:10',
    tone: 'warn' as const,
    data: [
      148, 151, 146, 142, 150, 161, 172, 168, 159, 166, 174, 169, 178, 196, 224,
      188, 176, 171, 180, 174, 168, 182, 188, 182,
    ],
  },
  {
    id: 'errors',
    label: 'Error rate',
    value: '0.24%',
    change: '30 errors in the last hour',
    tone: 'danger' as const,
    data: [
      0.12, 0.14, 0.11, 0.13, 0.18, 0.16, 0.22, 0.19, 0.17, 0.21, 0.24, 0.2,
      0.26, 0.31, 0.27, 0.23, 0.19, 0.22, 0.25, 0.21, 0.2, 0.23, 0.26, 0.24,
    ],
  },
]

const signals = [
  ['Availability', '99.98%', 'target 99.9%', 'ok'],
  ['Throughput', '12.8k rpm', 'peak 14.2k', 'ok'],
  ['Saturation', '54%', 'CPU cluster-wide', 'ok'],
  ['Queue depth', '312', 'workers · rising', 'warn'],
] as const

type AlertLevel = 'critical' | 'warning' | 'resolved'

const alerts: Array<{
  id: string
  level: AlertLevel
  title: string
  detail: string
  time: string
}> = [
  {
    id: 'al1',
    level: 'warning',
    title: 'workers memory above 80%',
    detail: 'jobs/workers · 12 of 12 replicas affected for 12m',
    time: '14:21',
  },
  {
    id: 'al2',
    level: 'resolved',
    title: 'edge-cache miss rate spike',
    detail: 'edge/edge-cache · returned to baseline after rollout',
    time: '12:04',
  },
  {
    id: 'al3',
    level: 'resolved',
    title: 'postgres failover drill',
    detail: 'data/postgres · replica promoted, no data loss',
    time: '09:15',
  },
]

const alertMeta: Record<
  AlertLevel,
  { variant: 'danger' | 'warning' | 'success'; label: string; icon: typeof Check }
> = {
  critical: { variant: 'danger', label: 'Critical', icon: AlertTriangle },
  warning: { variant: 'warning', label: 'Warning', icon: AlertTriangle },
  resolved: { variant: 'success', label: 'Resolved', icon: Check },
}

export function ObservabilityPage({
  project,
  onCreateProject,
}: {
  project: Project | null
  onCreateProject?: () => void
}) {
  if (!project) {
    return (
      <PageShell title="Observability" project={null}>
        <div className="flex min-h-[380px]">
          <ProjectEmptyState onCreate={onCreateProject} />
        </div>
      </PageShell>
    )
  }

  return (
    <PageShell
      title="Observability"
      project={project}
      actions={
        <span className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
          <span className="size-2 rounded-full bg-ring shadow-[0_0_8px_rgba(93,227,255,0.55)]" />
          live · 24h
        </span>
      }
    >
      <div className="space-y-6">
        <div>
          <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
            Signals
          </p>
          <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
            Is {project.name} healthy?
          </h2>
          <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
            Golden signals for the cluster, its workloads and the edge. Charts
            are illustrative until real metrics are connected.
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          {panels.map((panel) => (
            <section
              key={panel.id}
              className="rounded-xl border border-border/70 bg-card px-4 pt-4 pb-2"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-[11px] font-medium tracking-[0.1em] text-muted-foreground uppercase">
                    {panel.label}
                  </h3>
                  <p className="mt-1.5 font-mono text-[24px] leading-7 font-medium tracking-tight tabular-nums">
                    {panel.value}
                  </p>
                </div>
                <Radio className="mt-0.5 size-3.5 shrink-0 text-muted-2" />
              </div>
              <Sparkline
                data={panel.data}
                tone={panel.tone}
                label={`${panel.label} over the last 24 hours`}
                className="mt-2"
              />
              <p className="pb-2 text-[11px] leading-4 text-muted-2">
                {panel.change}
              </p>
            </section>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-5">
          <section className="rounded-xl border border-border/70 bg-card p-4 lg:col-span-2">
            <div className="flex items-center gap-2">
              <Activity className="size-3.5 text-muted-2" />
              <h2 className="text-[13px] leading-5 font-semibold">Golden signals</h2>
            </div>
            <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
              Cluster-wide, last 5 minutes
            </p>
            <dl className="mt-3 divide-y divide-border/50">
              {signals.map(([label, value, hint, state]) => (
                <div
                  key={label}
                  className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <dt className="text-[12px]">{label}</dt>
                    <dd className="text-[10px] leading-4 text-muted-2">{hint}</dd>
                  </div>
                  <span
                    className={cn(
                      'font-mono text-[12px] tabular-nums',
                      state === 'warn' ? 'text-warn' : 'text-foreground',
                    )}
                  >
                    {value}
                  </span>
                </div>
              ))}
            </dl>
          </section>

          <section className="rounded-xl border border-border/70 bg-card p-4 lg:col-span-3">
            <div className="flex items-center gap-2">
              <Info className="size-3.5 text-muted-2" />
              <h2 className="text-[13px] leading-5 font-semibold">Alert activity</h2>
            </div>
            <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
              Routed to the on-call channel
            </p>
            <div className="mt-3 space-y-1.5">
              {alerts.map((alert) => {
                const meta = alertMeta[alert.level]
                const Icon = meta.icon
                return (
                  <div
                    key={alert.id}
                    className="flex items-start gap-2.5 rounded-md border border-border/50 bg-secondary/30 px-2.5 py-2"
                  >
                    <Icon
                      className={cn(
                        'mt-0.5 size-3.5 shrink-0',
                        alert.level === 'critical'
                          ? 'text-destructive'
                          : alert.level === 'warning'
                            ? 'text-warn'
                            : 'text-ring',
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] leading-4 font-medium">
                        {alert.title}
                      </p>
                      <p className="truncate text-[10px] leading-4 text-muted-2">
                        {alert.detail}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <Badge variant={meta.variant}>{meta.label}</Badge>
                      <span className="font-mono text-[10px] text-muted-2">
                        {alert.time}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      </div>
    </PageShell>
  )
}
