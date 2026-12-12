import { useEffect, useState } from 'react'
import type { Project, ProjectChart, ProjectStats } from '@rig/shared'
import { ChartCard } from '@/components/charts/ChartCard'
import { StatsCard } from '@/components/charts/StatsCard'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { healthBadge, healthDot } from '@/lib/infra'
import { PageShell } from './PageShell'

export function OverviewPage({
  project,
  onCreateProject,
}: {
  project: Project | null
  onCreateProject?: () => void
}) {
  const [charts, setCharts] = useState<ProjectChart[]>([])
  const [stats, setStats] = useState<ProjectStats[]>([])

  // The Overview is written by the agent only. Charts and metric tiles are read
  // from the persisted run log, so they survive a restart and show up here
  // after the agent draws them in chat.
  useEffect(() => {
    if (!project) {
      setCharts([])
      setStats([])
      return
    }
    let cancelled = false
    void Promise.all([
      window.rig.getProjectCharts(project.id),
      window.rig.getProjectStats(project.id),
    ])
      .then(([chartList, statsList]) => {
        if (cancelled) return
        setCharts(chartList)
        setStats(statsList)
      })
      .catch((error: unknown) => {
        console.error('Could not load the project overview', error)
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

  const empty = charts.length === 0 && stats.length === 0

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

        {empty ? (
          <div className="rounded-xl border border-dashed border-border/70 bg-card/40 px-4 py-5">
            <p className="text-[12px] leading-5 text-muted-foreground">
              Nothing saved yet. Ask the agent for a chart or a row of metric
              tiles — for example spend by service, CPU over time, or
              availability, nodes, workloads and spend — and it saves them here.
            </p>
          </div>
        ) : null}

        {stats.length > 0 ? (
          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-[13px] leading-5 font-semibold">
                Metrics from the agent
              </h2>
              <span className="font-mono text-[11px] text-muted-2">
                {stats.length} saved
              </span>
            </div>
            <div className="space-y-3">
              {stats.map((entry, index) => (
                <StatsCard
                  key={`${entry.runId}-${entry.createdAt}-${index}`}
                  stats={entry.stats}
                  createdAt={entry.createdAt}
                />
              ))}
            </div>
          </section>
        ) : null}

        {charts.length > 0 ? (
          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-[13px] leading-5 font-semibold">
                Charts from the agent
              </h2>
              <span className="font-mono text-[11px] text-muted-2">
                {charts.length} saved
              </span>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              {charts.map((entry, index) => (
                <ChartCard
                  key={`${entry.runId}-${entry.createdAt}-${index}`}
                  chart={entry.chart}
                  createdAt={entry.createdAt}
                />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </PageShell>
  )
}
