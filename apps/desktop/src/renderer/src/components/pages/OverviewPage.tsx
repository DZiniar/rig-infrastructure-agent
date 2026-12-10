import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  CircleDollarSign,
  Gauge,
  Server,
} from 'lucide-react'
import type { Project, ProjectChart } from '@rig/shared'
import { ChartCard } from '@/components/charts/ChartCard'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { healthBadge, healthDot, services } from '@/lib/infra'
import { PageShell } from './PageShell'

function Stat({
  icon,
  label,
  value,
  hint,
  trend,
}: {
  icon: ReactNode
  label: string
  value: string
  hint: string
  trend?: 'up' | 'down'
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-card px-4 py-3.5">
      <div className="flex items-center gap-2 text-muted-foreground">
        {icon}
        <span className="text-[11px] font-medium tracking-[0.1em] uppercase">
          {label}
        </span>
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="font-mono text-[26px] leading-8 font-medium tracking-tight tabular-nums">
          {value}
        </span>
        {trend ? (
          <span
            className={cn(
              'flex items-center gap-0.5 font-mono text-[11px]',
              trend === 'up' ? 'text-warn' : 'text-ring',
            )}
          >
            {trend === 'up' ? (
              <ArrowUpRight className="size-3" />
            ) : (
              <ArrowDownRight className="size-3" />
            )}
            6.2%
          </span>
        ) : null}
      </div>
      <p className="mt-0.5 text-[11px] leading-4 text-muted-2">{hint}</p>
    </div>
  )
}

const facts = [
  ['Provider', 'provider'],
  ['Region', 'region'],
  ['Runtime', 'runtime'],
  ['Environment', 'environment'],
] as const

export function OverviewPage({
  project,
  onCreateProject,
}: {
  project: Project | null
  onCreateProject?: () => void
}) {
  const [charts, setCharts] = useState<ProjectChart[]>([])

  // Charts are read from the persisted run log, so they survive a restart and
  // show up here after the agent draws them in chat.
  useEffect(() => {
    if (!project) {
      setCharts([])
      return
    }
    let cancelled = false
    void window.rig
      .getProjectCharts(project.id)
      .then((list) => {
        if (!cancelled) setCharts(list)
      })
      .catch((error: unknown) => {
        console.error('Could not load the project charts', error)
      })
    return () => {
      cancelled = true
    }
  }, [project?.id])

  if (!project) {
    return (
      <PageShell title="Overview" project={null}>
        <div className="flex min-h-[380px]">
          <ProjectEmptyState onCreate={onCreateProject} />
        </div>
      </PageShell>
    )
  }

  const factsValue: Record<(typeof facts)[number][1], string> = {
    provider: project.provider,
    region: project.region,
    runtime: 'Kubernetes 1.31',
    environment: project.environment,
  }

  return (
    <PageShell
      title="Overview"
      project={project}
      actions={
        <Badge variant={healthBadge[project.health].variant}>
          <span className={cn('size-1.5 rounded-full', healthDot[project.health])} />
          {healthBadge[project.health].label}
        </Badge>
      }
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
              Infrastructure
            </p>
            <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
              {project.name}
            </h2>
            <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
              {project.description}
            </p>
          </div>
          <span className="font-mono text-[11px] text-muted-2">
            synced 2 min ago
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            icon={<Gauge className="size-3.5" />}
            label="Availability"
            value="99.98%"
            hint="Last 30 days"
          />
          <Stat
            icon={<Server className="size-3.5" />}
            label="Nodes"
            value="12 / 12"
            hint="3 pools · 96 vCPU allocated"
          />
          <Stat
            icon={<Boxes className="size-3.5" />}
            label="Workloads"
            value="148"
            hint="142 running · 6 pending"
          />
          <Stat
            icon={<CircleDollarSign className="size-3.5" />}
            label="Spend"
            value="$18.4k"
            hint="Current month to date"
            trend="up"
          />
        </div>

        <section>
          <div className="mb-2.5 flex items-center justify-between">
            <h2 className="text-[13px] leading-5 font-semibold">
              Charts from the agent
            </h2>
            <span className="font-mono text-[11px] text-muted-2">
              {charts.length > 0 ? `${charts.length} saved` : 'no charts yet'}
            </span>
          </div>
          {charts.length > 0 ? (
            <div className="grid gap-3 lg:grid-cols-2">
              {charts.map((entry) => (
                <ChartCard
                  key={`${entry.runId}-${entry.createdAt}-${entry.chart.title}`}
                  chart={entry.chart}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-border/70 bg-card/40 px-4 py-5">
              <p className="text-[12px] leading-5 text-muted-foreground">
                Ask the agent for a chart, for example spend by service or CPU
                over time. Charts it renders in the chat are saved here.
              </p>
            </div>
          )}
        </section>

        <section>
          <div className="mb-2.5 flex items-center justify-between">
            <h2 className="text-[13px] leading-5 font-semibold">Workloads</h2>
            <span className="font-mono text-[11px] text-muted-2">
              6 of 148 shown
            </span>
          </div>
          <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-border/70 bg-secondary/40 text-[10px] tracking-[0.1em] text-muted-2 uppercase">
                  <th className="px-4 py-2 font-medium">Service</th>
                  <th className="px-3 py-2 font-medium">Replicas</th>
                  <th className="px-3 py-2 font-medium">CPU</th>
                  <th className="px-3 py-2 font-medium">Memory</th>
                  <th className="px-4 py-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {services.map((service) => (
                  <tr
                    key={service.name}
                    className="border-b border-border/50 last:border-0 hover:bg-secondary/20"
                  >
                    <td className="px-4 py-2.5">
                      <span className="font-mono text-[12px] text-foreground">
                        {service.name}
                      </span>
                      <span className="ml-2 text-[11px] text-muted-2">
                        {service.namespace}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums">
                      {service.replicas}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-mono tabular-nums">{service.cpu}%</span>
                      <span className="ml-2 inline-block h-1 w-10 overflow-hidden rounded-full bg-secondary align-middle">
                        <span
                          className="block h-full rounded-full bg-ring/70"
                          style={{ width: `${service.cpu}%` }}
                        />
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono tabular-nums">
                      {service.memory}%
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Badge variant={healthBadge[service.health].variant}>
                        {healthBadge[service.health].label}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-border/70 bg-card p-4">
          <h2 className="text-[13px] leading-5 font-semibold">Cluster</h2>
          <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
            Control plane and node pools
          </p>
          <dl className="mt-3.5 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {facts.map(([label, key]) => (
              <div key={key} className="rounded-md bg-secondary/40 px-2.5 py-2">
                <dt className="text-[11px] leading-4 text-muted-2">{label}</dt>
                <dd className="truncate font-mono text-[12px]">{factsValue[key]}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </PageShell>
  )
}
