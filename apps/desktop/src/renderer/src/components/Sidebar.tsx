import {
  Activity,
  Boxes,
  ChevronRight,
  Loader2,
  Plus,
  Radio,
} from 'lucide-react'
import type { Account, AppInfo, Project } from '@rig/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { relativeTime } from '@/lib/types'

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || 'R'
  )
}

const healthStyles: Record<Project['health'], string> = {
  healthy: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.5)]',
  degraded: 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.45)]',
  offline: 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.45)]',
}

const environmentStyles: Record<Project['environment'], string> = {
  production: 'text-rose-300/90',
  staging: 'text-sky-300/90',
  development: 'text-emerald-300/90',
}

type SidebarProps = {
  projects: Project[]
  activeId: string | null
  runningProjectId: string | null
  appInfo: AppInfo | null
  account: Account | null
  onSelect: (id: string) => void
  onCreate: () => void
  onManageAccount: () => void
}

export function Sidebar({
  projects,
  activeId,
  runningProjectId,
  appInfo,
  account,
  onSelect,
  onCreate,
  onManageAccount,
}: SidebarProps) {
  const isMac = appInfo?.platform === 'darwin'
  const live = appInfo?.runtime === 'live'
  const guest = account?.user.isAnonymous ?? true

  return (
    <aside className="flex w-[276px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
      <div
        className={cn(
          'app-drag flex h-14 items-center gap-2.5 border-b border-sidebar-border/70 px-4',
          isMac && 'pl-20',
        )}
      >
        <div className="grid size-7 place-items-center rounded-md bg-gradient-to-br from-emerald-300 to-emerald-600 text-emerald-950 shadow-[0_0_18px_rgba(52,211,153,0.25)]">
          <Activity className="size-4" strokeWidth={2.6} />
        </div>
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-[15px] font-semibold tracking-tight">Rig</span>
          <span className="font-mono text-[10px] text-muted-foreground/70">
            v{appInfo?.version ?? '0.1.0'}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between px-4 pt-5 pb-2">
        <span className="text-[10px] font-semibold tracking-[0.16em] text-muted-foreground/70 uppercase">
          Projects
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onCreate}
          className="app-no-drag size-6 text-muted-foreground hover:text-foreground"
          aria-label="New project"
        >
          <Plus className="size-4" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {projects.map((project) => {
          const active = project.id === activeId
          const running = project.id === runningProjectId
          return (
            <button
              key={project.id}
              onClick={() => onSelect(project.id)}
              className={cn(
                'group flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors',
                active
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
              )}
            >
              <span className="relative grid size-7 shrink-0 place-items-center rounded-md border border-border/60 bg-background/40">
                <Boxes className="size-3.5 text-muted-foreground" />
                <span
                  className={cn(
                    'absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-sidebar',
                    healthStyles[project.health],
                  )}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">
                  {project.name}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                  <span
                    className={cn(
                      'font-mono tracking-wide uppercase',
                      environmentStyles[project.environment],
                    )}
                  >
                    {project.environment.slice(0, 4)}
                  </span>
                  <span className="text-border">/</span>
                  <span className="truncate">{project.provider}</span>
                </span>
              </span>
              {running ? (
                <Loader2 className="size-3.5 animate-spin text-ring" />
              ) : active ? (
                <ChevronRight className="size-3.5 text-muted-foreground/60" />
              ) : (
                <span className="text-[10px] text-muted-foreground/0 transition-colors group-hover:text-muted-foreground/60">
                  {relativeTime(project.lastActiveAt)}
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div className="space-y-2 border-t border-sidebar-border/70 p-3">
        <button
          type="button"
          onClick={onManageAccount}
          className="group flex w-full items-center gap-2.5 rounded-md border border-border/60 bg-card/40 px-2.5 py-2 text-left transition-colors hover:bg-sidebar-accent/60"
          aria-label="Manage account"
        >
          <span className="grid size-7 shrink-0 place-items-center rounded-full border border-border/70 bg-secondary font-mono text-[10px] text-ring">
            {account ? initials(account.user.name) : '…'}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12px] font-medium">
              {account ? account.user.name : 'Loading account'}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <span className="truncate">
                {!account
                  ? 'Connecting to the API'
                  : guest
                    ? 'Guest workspace'
                    : account.user.email}
              </span>
              {account && (guest || account.isAdmin) ? (
                <span
                  className={cn(
                    'shrink-0 rounded-sm border px-1 font-mono text-[8.5px] tracking-wide uppercase',
                    guest
                      ? 'border-border/70 text-muted-foreground/80'
                      : 'border-ring/40 text-ring',
                  )}
                >
                  {guest ? 'guest' : 'admin'}
                </span>
              ) : null}
            </span>
          </span>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5" />
        </button>

        <div className="rounded-md border border-border/60 bg-card/40 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400/60" />
              <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
            </span>
            <span className="text-[11.5px] font-medium">
              {live ? 'Live LangGraph runtime' : 'Local mock runtime'}
            </span>
            <Badge variant="outline" className="ml-auto px-1.5 py-0 text-[9px]">
              {live ? 'LIVE' : 'MOCK'}
            </Badge>
          </div>
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-muted-foreground">
            {live
              ? `${appInfo?.model ?? 'OpenCode Go'} connected. Tools are still read-only.`
              : 'No model key yet. The live LangGraph sidecar takes over when the agent is up.'}
          </p>
          <div className="mt-2 flex items-center gap-1.5 text-[10px] text-muted-foreground/70">
            <Radio className="size-3 text-ring/70" />
            <span className="font-mono">127.0.0.1:8788</span>
            <span className="ml-auto font-mono">
              {live ? 'online' : 'offline'}
            </span>
          </div>
        </div>
      </div>
    </aside>
  )
}
