import type { ReactNode } from 'react'
import {
  ArrowDownRight,
  ArrowUpRight,
  Boxes,
  CircleDollarSign,
  Gauge,
  Server,
} from 'lucide-react'
import type { Project } from '@rig/shared'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { PageShell } from './PageShell'

type ServiceHealth = 'healthy' | 'degraded' | 'offline'

const services: Array<{
  name: string
  namespace: string
  replicas: string
  cpu: number
  memory: number
  health: ServiceHealth
}> = [
  { name: 'api-gateway', namespace: 'edge', replicas: '6/6', cpu: 42, memory: 61, health: 'healthy' },
  { name: 'control-plane', namespace: 'rig-system', replicas: '3/3', cpu: 28, memory: 44, health: 'healthy' },
  { name: 'workers', namespace: 'jobs', replicas: '11/12', cpu: 71, memory: 78, health: 'degraded' },
  { name: 'postgres', namespace: 'data', replicas: '3/3', cpu: 36, memory: 82, health: 'healthy' },
  { name: 'redis', namespace: 'data', replicas: '2/2', cpu: 12, memory: 29, health: 'healthy' },
  { name: 'edge-cache', namespace: 'edge', replicas: '4/4', cpu: 19, memory: 35, health: 'healthy' },
]

const healthBadge: Record<ServiceHealth, { variant: 'success' | 'warning' | 'danger'; label: string }> = {
  healthy: { variant: 'success', label: 'Healthy' },
  degraded: { variant: 'warning', label: 'Degraded' },
  offline: { variant: 'danger', label: 'Offline' },
}

const healthDot: Record<Project['health'], string> = {
  healthy: 'bg-ring',
  degraded: 'bg-warn',
  offline: 'bg-destructive',
}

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

function Meter({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-mono tabular-nums">{value}%</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary">
        <div className={cn('h-full rounded-full', tone)} style={{ width: `${value}%` }} />
      </div>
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

        <div className="grid gap-4 lg:grid-cols-3">
          <Panel title="Cluster" hint="Control plane and node pools">
            <dl className="space-y-2.5">
              {facts.map(([label, key]) => (
                <div key={key} className="flex items-center justify-between gap-3">
                  <dt className="text-[12px] text-muted-foreground">{label}</dt>
                  <dd className="truncate font-mono text-[12px]">
                    {factsValue[key]}
                  </dd>
                </div>
              ))}
            </dl>
          </Panel>

          <Panel title="Capacity" hint="Cluster-wide utilisation">
            <div className="space-y-3">
              <Meter label="CPU" value={54} tone="bg-ring" />
              <Meter label="Memory" value={67} tone="bg-warn" />
              <Meter label="Storage" value={38} tone="bg-ring" />
            </div>
          </Panel>

          <Panel title="Cost by service" hint="Month to date · $18,412">
            <div className="space-y-2">
              {[
                { label: 'Compute', value: 8240 },
                { label: 'Data', value: 5120 },
                { label: 'Network', value: 3180 },
                { label: 'Other', value: 1872 },
              ].map((cost) => (
                <div
                  key={cost.label}
                  className="flex items-center justify-between gap-3 rounded-md bg-secondary/40 px-2.5 py-1.5"
                >
                  <span className="text-[12px] text-muted-foreground">
                    {cost.label}
                  </span>
                  <span className="font-mono text-[12px] tabular-nums">
                    ${cost.value.toLocaleString('en-US')}
                  </span>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </PageShell>
  )
}
