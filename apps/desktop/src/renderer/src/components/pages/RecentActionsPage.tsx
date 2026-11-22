import type { Project } from '@rig/shared'
import {
  AlertTriangle,
  Check,
  Clock,
  History,
  Lock,
  ShieldCheck,
} from 'lucide-react'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { Badge } from '@/components/ui/badge'
import { PageShell } from './PageShell'

type ActionState = 'applied' | 'planned' | 'pending' | 'failed'

type Action = {
  id: string
  tool: string
  command: string
  actor: string
  time: string
  duration: string
  state: ActionState
}

type ActionGroup = {
  label: string
  actions: Action[]
}

const groups: ActionGroup[] = [
  {
    label: 'Today',
    actions: [
      {
        id: 'a1',
        tool: 'terraform',
        command: 'plan -target=module.workers',
        actor: 'Rig agent',
        time: '14:32',
        duration: '38s',
        state: 'planned',
      },
      {
        id: 'a2',
        tool: 'kubectl',
        command: 'rollout restart deploy/api-gateway',
        actor: 'Mira Chen',
        time: '14:08',
        duration: '52s',
        state: 'applied',
      },
      {
        id: 'a3',
        tool: 'aws',
        command: 'rds create-db-snapshot --db-instance-identifier main',
        actor: 'Rig agent',
        time: '13:41',
        duration: '2m 14s',
        state: 'applied',
      },
      {
        id: 'a4',
        tool: 'terraform',
        command: 'apply -target=module.edge-cache',
        actor: 'Rig agent',
        time: '12:55',
        duration: '—',
        state: 'pending',
      },
      {
        id: 'a5',
        tool: 'helm',
        command: 'upgrade workers ./charts/workers --atomic',
        actor: 'Mira Chen',
        time: '11:20',
        duration: '4m 06s',
        state: 'failed',
      },
    ],
  },
  {
    label: 'Yesterday',
    actions: [
      {
        id: 'b1',
        tool: 'kubectl',
        command: 'scale statefulset/postgres --replicas=3',
        actor: 'Rig agent',
        time: '19:12',
        duration: '1m 02s',
        state: 'applied',
      },
      {
        id: 'b2',
        tool: 'aws',
        command: 'cloudwatch get-metric-data --namespace RIG/Prod',
        actor: 'Rig agent',
        time: '18:47',
        duration: '6s',
        state: 'applied',
      },
      {
        id: 'b3',
        tool: 'terraform',
        command: 'plan -var-file=staging.tfvars',
        actor: 'Noah Park',
        time: '16:33',
        duration: '44s',
        state: 'planned',
      },
    ],
  },
]

const stateMeta: Record<
  ActionState,
  { label: string; variant: 'success' | 'warning' | 'danger' | 'outline'; icon: typeof Check }
> = {
  applied: { label: 'Applied', variant: 'success', icon: Check },
  planned: { label: 'Planned', variant: 'outline', icon: ShieldCheck },
  pending: { label: 'Awaiting approval', variant: 'warning', icon: Lock },
  failed: { label: 'Failed', variant: 'danger', icon: AlertTriangle },
}

const stats = [
  { label: 'Actions today', value: '5', hint: '3 applied by the agent' },
  { label: 'Awaiting approval', value: '1', hint: 'Terraform apply' },
  { label: 'Failed', value: '1', hint: 'workers rollout' },
  { label: 'Median duration', value: '52s', hint: 'Last 7 days' },
]

export function RecentActionsPage({
  project,
  onCreateProject,
}: {
  project: Project | null
  onCreateProject?: () => void
}) {
  if (!project) {
    return (
      <PageShell title="Recent actions" project={null}>
        <div className="flex min-h-[380px]">
          <ProjectEmptyState onCreate={onCreateProject} />
        </div>
      </PageShell>
    )
  }

  return (
    <PageShell
      title="Recent actions"
      project={project}
      actions={
        <Badge variant="outline" className="font-mono">
          Last 7 days
        </Badge>
      }
    >
      <div className="space-y-6">
        <div>
          <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
            Audit trail
          </p>
          <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
            Everything the agent touched
          </h2>
          <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
            Read-only calls and changes in {project.name}. Writes stay here until
            someone approves them.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {stats.map((stat) => (
            <div
              key={stat.label}
              className="rounded-xl border border-border/70 bg-card px-4 py-3.5"
            >
              <p className="text-[11px] font-medium tracking-[0.1em] text-muted-foreground uppercase">
                {stat.label}
              </p>
              <p className="mt-2 font-mono text-[26px] leading-8 font-medium tracking-tight tabular-nums">
                {stat.value}
              </p>
              <p className="mt-0.5 text-[11px] leading-4 text-muted-2">
                {stat.hint}
              </p>
            </div>
          ))}
        </div>

        <div className="space-y-5">
          {groups.map((group) => (
            <section key={group.label}>
              <div className="mb-2 flex items-center gap-2">
                <History className="size-3.5 text-muted-2" />
                <h2 className="text-[11px] font-semibold tracking-[0.12em] text-muted-2 uppercase">
                  {group.label}
                </h2>
                <span className="font-mono text-[10px] text-muted-2">
                  {group.actions.length}
                </span>
              </div>
              <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
                {group.actions.map((action) => {
                  const meta = stateMeta[action.state]
                  const Icon = meta.icon
                  return (
                    <div
                      key={action.id}
                      className="flex items-start gap-3 border-b border-border/50 px-4 py-3 last:border-0 hover:bg-secondary/20"
                    >
                      <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md border border-border/60 bg-background/40 text-muted-foreground">
                        <Icon className="size-3.5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                          <span className="font-mono text-[11px] tracking-wide text-ring uppercase">
                            {action.tool}
                          </span>
                          <code className="min-w-0 break-all font-mono text-[12px] text-foreground/90">
                            {action.command}
                          </code>
                        </div>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-2">
                          <span>{action.actor}</span>
                          <span aria-hidden="true">·</span>
                          <span className="flex items-center gap-1">
                            <Clock className="size-3" />
                            {action.time}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{action.duration}</span>
                        </p>
                      </div>
                      <Badge variant={meta.variant} className="mt-0.5 shrink-0">
                        {meta.label}
                      </Badge>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>

        <p className="flex items-start gap-2 rounded-lg border border-border/60 bg-secondary/20 px-3 py-2.5 text-[12px] leading-5 text-muted-foreground">
          <Lock className="mt-0.5 size-3.5 shrink-0 text-warn" />
          Changes wait for approval. In this demo the log is static data; the run
          history is the next step toward real tools.
        </p>
      </div>
    </PageShell>
  )
}
