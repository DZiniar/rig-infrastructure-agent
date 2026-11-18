import {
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
  healthy: 'bg-ring shadow-[0_0_8px_rgba(93,227,255,0.55)]',
  degraded: 'bg-warn shadow-[0_0_8px_rgba(242,193,78,0.45)]',
  offline: 'bg-destructive shadow-[0_0_8px_rgba(255,99,99,0.45)]',
}

const environmentStyles: Record<Project['environment'], string> = {
  production: 'text-destructive/90',
  staging: 'text-warn/90',
  development: 'text-ring/90',
}

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

type SidebarProps = {
  projects: Project[]
  activeId: string | null
  runningProjectId: string | null
  appInfo: AppInfo | null
  account: Account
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

  return (
    <aside className="flex w-[276px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
      <div
        className={cn(
          'app-drag flex h-14 shrink-0 items-center gap-2.5 border-b border-sidebar-border/70 px-4',
          isMac && 'pl-20',
        )}
      >
        <div className="grid size-8 shrink-0 place-items-center rounded-lg border border-ring/40 bg-ring/10 font-mono text-[13px] font-bold text-ring">
          R
        </div>
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="text-[15px] font-semibold tracking-tight">Rig</span>
          <span className="font-mono text-[11px] text-muted-foreground">
            v{appInfo?.version ?? '0.1.0'}
          </span>
        </div>
      </div>

      <div className="flex h-11 shrink-0 items-center justify-between pl-4 pr-2.5">
        <span className="text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          Projects
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onCreate}
          className="app-no-drag size-7 text-muted-foreground hover:text-foreground"
          aria-label="New project"
        >
          <Plus className="size-4" />
        </Button>
      </div>

      <nav
        aria-label="Projects"
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3"
      >
        {projects.length === 0 ? (
          <p className="px-2 py-3 text-[12px] leading-5 text-muted-foreground">
            No projects yet. Create one to start a conversation.
          </p>
        ) : null}
        {projects.map((project) => {
          const active = project.id === activeId
          const running = project.id === runningProjectId
          return (
            <button
              key={project.id}
              type="button"
              onClick={() => onSelect(project.id)}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'group flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors',
                focusRing,
                active
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
              )}
            >
              <span className="relative grid size-8 shrink-0 place-items-center rounded-md border border-border/60 bg-background/40">
                <Boxes className="size-4 text-muted-foreground" />
                <span
                  className={cn(
                    'absolute -right-1 -bottom-1 size-2 rounded-full ring-2 ring-sidebar',
                    healthStyles[project.health],
                  )}
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-5 font-medium">
                  {project.name}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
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
                <Loader2
                  className="size-3.5 shrink-0 animate-spin text-ring"
                  aria-label="Agent is running"
                />
              ) : active ? (
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
              ) : (
                <span className="shrink-0 text-[11px] text-muted-foreground/0 transition-colors group-hover:text-muted-foreground/80">
                  {relativeTime(project.lastActiveAt)}
                </span>
              )}
            </button>
          )
        })}
      </nav>

      <div className="shrink-0 space-y-1.5 border-t border-sidebar-border/70 p-2">
        <button
          type="button"
          onClick={onManageAccount}
          className={cn(
            'group flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-sidebar-accent/60',
            focusRing,
          )}
          aria-label="Manage account"
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full border border-border/70 bg-secondary font-mono text-[11px] text-ring">
            {initials(account.user.name)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] leading-5 font-medium">
              {account.user.name}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
              <span className="truncate">{account.user.email}</span>
              {account.isAdmin ? (
                <span className="shrink-0 rounded-sm border border-ring/40 px-1 font-mono text-[10px] tracking-wide text-ring uppercase">
                  admin
                </span>
              ) : null}
            </span>
          </span>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5" />
        </button>

        <div className="rounded-md border border-border/60 bg-card/40 px-3 py-3">
          <div className="flex items-center gap-2">
            <span className="relative flex size-2 shrink-0">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-ring/60" />
              <span className="relative inline-flex size-2 rounded-full bg-ring" />
            </span>
            <span className="truncate text-[12px] leading-5 font-medium">
              {live ? 'Live LangGraph runtime' : 'Local mock runtime'}
            </span>
            <Badge variant="outline" className="ml-auto shrink-0 px-1.5 py-0 font-mono text-[10px]">
              {live ? 'LIVE' : 'MOCK'}
            </Badge>
          </div>
          <p className="mt-1.5 text-[11px] leading-[1.45] text-muted-foreground">
            {live
              ? `${appInfo?.model ?? 'OpenCode Go'} connected. Tools are still read-only.`
              : 'No model key yet. The live LangGraph sidecar takes over when the agent is up.'}
          </p>
          <div className="mt-2.5 flex items-center gap-1.5 border-t border-border/40 pt-2.5 text-[11px] text-muted-foreground">
            <Radio className="size-3 text-ring/70" />
            <span className="font-mono">127.0.0.1:8788</span>
            <span className="ml-auto font-mono">{live ? 'online' : 'offline'}</span>
          </div>
        </div>
      </div>
    </aside>
  )
}
