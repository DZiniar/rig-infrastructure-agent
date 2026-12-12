import { useState } from 'react'
import {
  Activity,
  Boxes,
  ChartColumn,
  Check,
  ChevronRight,
  ChevronsUpDown,
  History,
  LayoutDashboard,
  ListChecks,
  Loader2,
  MessageSquare,
  Plus,
  Settings,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import type { Account, AppInfo, Project } from '@rig/shared'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/ThemeToggle'
import { cn } from '@/lib/utils'
import { environmentLabel } from '@/lib/infra'
import { relativeTime, type WorkspacePage } from '@/lib/types'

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
  healthy: 'bg-ring shadow-[0_0_8px_var(--ring-glow)]',
  degraded: 'bg-warn shadow-[0_0_8px_var(--warn-glow)]',
  offline: 'bg-destructive shadow-[0_0_8px_var(--danger-glow)]',
}

const environmentStyles: Record<Project['environment'], string> = {
  production: 'text-destructive/90',
  staging: 'text-warn/90',
  development: 'text-ring/90',
}

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

const navItems: Array<{
  id: WorkspacePage
  label: string
  icon: typeof MessageSquare
}> = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'diagrams', label: 'Diagrams', icon: ChartColumn },
  { id: 'observability', label: 'Observability', icon: Activity },
  { id: 'actions', label: 'Recent actions', icon: History },
  { id: 'permissions', label: 'Permissions', icon: ShieldCheck },
]

type SidebarProps = {
  projects: Project[]
  activeId: string | null
  runningProjectId: string | null
  page: WorkspacePage
  appInfo: AppInfo | null
  account: Account
  onSelect: (id: string) => void
  onNavigate: (page: WorkspacePage) => void
  onCreate: () => void
  onDelete: (project: Project) => void
  onSetup: () => void
  onManageAccount: () => void
}

export function Sidebar({
  projects,
  activeId,
  runningProjectId,
  page,
  appInfo,
  account,
  onSelect,
  onNavigate,
  onCreate,
  onDelete,
  onSetup,
  onManageAccount,
}: SidebarProps) {
  const isMac = appInfo?.platform === 'darwin'
  const [pickerOpen, setPickerOpen] = useState(false)
  const activeProject =
    projects.find((project) => project.id === activeId) ?? null
  const running = runningProjectId !== null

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

      <div className="relative shrink-0 border-b border-sidebar-border/70 p-2">
        <button
          type="button"
          onClick={() => setPickerOpen((open) => !open)}
          aria-expanded={pickerOpen}
          aria-controls="project-picker"
          className={cn(
            'group flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-sidebar-accent/60',
            pickerOpen && 'bg-sidebar-accent/60',
            focusRing,
          )}
        >
          <span className="relative grid size-8 shrink-0 place-items-center rounded-md border border-border/60 bg-background/40">
            <Boxes className="size-4 text-muted-foreground" />
            {activeProject ? (
              <span
                className={cn(
                  'absolute -right-1 -bottom-1 size-2 rounded-full ring-2 ring-sidebar',
                  healthStyles[activeProject.health],
                )}
              />
            ) : null}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] leading-5 font-medium">
              {activeProject?.name ?? 'No project selected'}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
              {activeProject ? (
                <>
                  <span
                    className={cn(
                      'font-mono tracking-wide uppercase',
                      environmentStyles[activeProject.environment],
                    )}
                  >
                    {environmentLabel[activeProject.environment]}
                  </span>
                  <span className="text-border">/</span>
                  <span className="truncate">
                    {activeProject.provider} · {activeProject.region}
                  </span>
                </>
              ) : (
                <span>Select a project to continue</span>
              )}
            </span>
          </span>
          {running && runningProjectId === activeId ? (
            <Loader2
              className="size-3.5 shrink-0 animate-spin text-ring"
              aria-label="Agent is running"
            />
          ) : (
            <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground/60" />
          )}
        </button>

        {pickerOpen ? (
          <div
            id="project-picker"
            className="mt-1 overflow-hidden rounded-md border border-border/70 bg-card"
          >
            <div className="max-h-64 overflow-y-auto p-1">
              {projects.length === 0 ? (
                <p className="px-2 py-2 text-[12px] leading-5 text-muted-foreground">
                  No projects yet.
                </p>
              ) : null}
              {projects.map((project) => {
                const active = project.id === activeId
                return (
                  <div
                    key={project.id}
                    className={cn(
                      'group flex items-center rounded-sm transition-colors',
                      active
                        ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                        : 'text-sidebar-foreground/80 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(project.id)
                        setPickerOpen(false)
                      }}
                      className={cn(
                        'flex min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2 py-1.5 text-left',
                        focusRing,
                      )}
                    >
                      <span className="relative grid size-6 shrink-0 place-items-center rounded border border-border/60 bg-background/40">
                        <Boxes className="size-3.5 text-muted-foreground" />
                        <span
                          className={cn(
                            'absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-2 ring-card',
                            healthStyles[project.health],
                          )}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] leading-4 font-medium">
                          {project.name}
                        </span>
                        <span className="block truncate text-[10px] leading-4 text-muted-foreground">
                          {project.environment} · {project.provider}
                        </span>
                      </span>
                      {project.id === runningProjectId ? (
                        <Loader2 className="size-3 shrink-0 animate-spin text-ring" />
                      ) : active ? (
                        <Check className="size-3.5 shrink-0 text-ring" />
                      ) : (
                        <span className="shrink-0 text-[10px] text-muted-foreground/70">
                          {relativeTime(project.lastActiveAt)}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(project)}
                      aria-label={`Delete ${project.name}`}
                      title={`Delete ${project.name}`}
                      className={cn(
                        'mr-1 grid size-6 shrink-0 place-items-center rounded text-muted-foreground/60 opacity-0 transition-colors group-hover:opacity-100 hover:bg-destructive/15 hover:text-destructive focus-visible:opacity-100',
                        focusRing,
                      )}
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                )
              })}
            </div>
            <div className="border-t border-border/60 p-1">
              {activeProject ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setPickerOpen(false)
                    onSetup()
                  }}
                  className="h-8 w-full justify-start gap-2 px-2 text-[12px] text-muted-foreground hover:text-foreground"
                >
                  <ListChecks className="size-3.5" />
                  Project setup
                  {activeProject.onboardingCompletedAt === null ? (
                    <span className="ml-auto rounded-sm border border-warn/40 px-1 font-mono text-[9px] tracking-wide text-warn uppercase">
                      todo
                    </span>
                  ) : null}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPickerOpen(false)
                  onCreate()
                }}
                className="h-8 w-full justify-start gap-2 px-2 text-[12px] text-muted-foreground hover:text-foreground"
              >
                <Plus className="size-3.5" />
                New project
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <nav
        aria-label="Workspace"
        className="min-h-0 flex-1 overflow-y-auto px-2 py-3"
      >
        <p className="px-2 pb-1.5 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          Workspace
        </p>
        <div className="space-y-0.5">
          {navItems.map((item) => {
            const active = page === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onNavigate(item.id)
                  setPickerOpen(false)
                }}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'group flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] leading-5 font-medium transition-colors',
                  focusRing,
                  active
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                    : 'text-sidebar-foreground/75 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
                )}
              >
                <item.icon
                  className={cn(
                    'size-4 shrink-0',
                    active
                      ? 'text-ring'
                      : 'text-muted-foreground group-hover:text-foreground',
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.id === 'chat' && running ? (
                  <Loader2
                    className="size-3.5 shrink-0 animate-spin text-ring"
                    aria-label="Agent is running"
                  />
                ) : null}
              </button>
            )
          })}
        </div>
      </nav>

      <div className="shrink-0 space-y-1.5 border-t border-sidebar-border/70 p-2">
        <button
          type="button"
          onClick={() => {
            onNavigate('settings')
            setPickerOpen(false)
          }}
          aria-current={page === 'settings' ? 'page' : undefined}
          className={cn(
            'group flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] leading-5 font-medium transition-colors',
            focusRing,
            page === 'settings'
              ? 'bg-sidebar-accent text-sidebar-accent-foreground'
              : 'text-sidebar-foreground/75 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
          )}
        >
          <Settings
            className={cn(
              'size-4 shrink-0',
              page === 'settings'
                ? 'text-ring'
                : 'text-muted-foreground group-hover:text-foreground',
            )}
          />
          <span className="min-w-0 flex-1 truncate">Settings</span>
        </button>
        <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[13px] leading-5 font-medium text-sidebar-foreground/75">
          <span>Theme</span>
          <ThemeToggle size="small" />
        </div>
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
      </div>
    </aside>
  )
}
