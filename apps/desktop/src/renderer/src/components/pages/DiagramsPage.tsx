import type { ReactNode } from 'react'
import type { Project } from '@rig/shared'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { cn } from '@/lib/utils'
import { capacity, cost, nodePools, services } from '@/lib/infra'
import { PageShell } from './PageShell'
import { Sparkline } from './Sparkline'

function Panel({
  title,
  hint,
  children,
}: {
  title: string
  hint: string
  children: ReactNode
}) {
  return (
    <section className="rounded-xl border border-border/70 bg-card p-4">
      <h2 className="text-[13px] leading-5 font-semibold">{title}</h2>
      <p className="mt-0.5 text-[11px] leading-4 text-muted-2">{hint}</p>
      <div className="mt-3.5">{children}</div>
    </section>
  )
}

export function DiagramsPage({
  project,
  onCreateProject,
}: {
  project: Project | null
  onCreateProject?: () => void
}) {
  if (!project) {
    return (
      <PageShell title="Diagrams" project={null}>
        <div className="flex min-h-[380px]">
          <ProjectEmptyState onCreate={onCreateProject} />
        </div>
      </PageShell>
    )
  }

  const costTotal = cost.reduce((sum, item) => sum + item.value, 0)
  const nodeTotal = nodePools.reduce((sum, pool) => sum + pool.nodes, 0)

  return (
    <PageShell
      title="Diagrams"
      project={project}
      actions={
        <span className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
          <span className="size-2 rounded-full bg-ring shadow-[0_0_8px_var(--ring-glow)]" />
          live · 24h
        </span>
      }
    >
      <div className="space-y-6">
        <div>
          <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
            Infrastructure
          </p>
          <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
            Charts for {project.name}
          </h2>
          <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
            Capacity, workload and spend charts for the cluster. Figures are
            illustrative until real metrics are connected.
          </p>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          {capacity.map((meter) => (
            <section
              key={meter.id}
              className="rounded-xl border border-border/70 bg-card px-4 pt-4 pb-2"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-[11px] font-medium tracking-[0.1em] text-muted-foreground uppercase">
                    {meter.label}
                  </h3>
                  <p className="mt-1.5 font-mono text-[24px] leading-7 font-medium tracking-tight tabular-nums">
                    {meter.value}%
                  </p>
                </div>
                <span className="mt-0.5 shrink-0 rounded-sm border border-border/60 px-1.5 py-0.5 font-mono text-[10px] tracking-wide text-muted-2 uppercase">
                  24h
                </span>
              </div>
              <Sparkline
                data={meter.data}
                tone={meter.tone}
                label={`${meter.label} utilisation over the last 24 hours`}
                className="mt-2"
              />
              <p className="pb-2 text-[11px] leading-4 text-muted-2">
                Cluster-wide utilisation
              </p>
            </section>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Cost by service" hint={`Month to date · $${costTotal.toLocaleString('en-US')}`}>
            <div className="space-y-2.5">
              {cost.map((item) => {
                const share = Math.round((item.value / costTotal) * 100)
                return (
                  <div key={item.label}>
                    <div className="flex items-baseline justify-between gap-3 text-[12px]">
                      <span className="text-muted-foreground">{item.label}</span>
                      <span className="font-mono tabular-nums">
                        ${item.value.toLocaleString('en-US')}
                        <span className="ml-2 text-muted-2">{share}%</span>
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary">
                      <div
                        className="h-full rounded-full bg-ring"
                        style={{ width: `${share}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </Panel>

          <Panel title="Node pools" hint={`${nodeTotal} nodes · 96 vCPU allocated`}>
            <div className="space-y-2.5">
              {nodePools.map((pool) => {
                const share = Math.round((pool.nodes / nodeTotal) * 100)
                return (
                  <div key={pool.label}>
                    <div className="flex items-baseline justify-between gap-3 text-[12px]">
                      <span className="text-muted-foreground">{pool.label}</span>
                      <span className="font-mono tabular-nums">
                        {pool.nodes} nodes
                        <span className="ml-2 text-muted-2">{pool.vcpu} vCPU</span>
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary">
                      <div
                        className="h-full rounded-full bg-ring/70"
                        style={{ width: `${share}%` }}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          </Panel>
        </div>

        <Panel title="Workload usage" hint="CPU and memory per service">
          <div className="space-y-3">
            {services.map((service) => (
              <div key={service.name} className="grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-3">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[12px]">{service.name}</p>
                  <p className="truncate text-[10px] leading-4 text-muted-2">
                    {service.namespace}
                  </p>
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="w-8 shrink-0 font-mono text-[10px] text-muted-2 uppercase">
                      CPU
                    </span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                      <div
                        className={cn(
                          'h-full rounded-full',
                          service.cpu >= 70 ? 'bg-warn' : 'bg-ring/70',
                        )}
                        style={{ width: `${service.cpu}%` }}
                      />
                    </div>
                    <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums">
                      {service.cpu}%
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-8 shrink-0 font-mono text-[10px] text-muted-2 uppercase">
                      Mem
                    </span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                      <div
                        className={cn(
                          'h-full rounded-full',
                          service.memory >= 75 ? 'bg-warn' : 'bg-ring/70',
                        )}
                        style={{ width: `${service.memory}%` }}
                      />
                    </div>
                    <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums">
                      {service.memory}%
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </PageShell>
  )
}
