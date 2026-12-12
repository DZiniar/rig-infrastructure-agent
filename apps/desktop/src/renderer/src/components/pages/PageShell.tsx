import type { ReactNode } from 'react'
import type { Project } from '@rig/shared'
import { Badge } from '@/components/ui/badge'

type PageShellProps = {
  title: string
  project: Project | null
  /** Header badge text; omit it to hide the badge. */
  badge?: string | null
  /** Replaces the project line in the header; `null` hides it. */
  context?: ReactNode
  actions?: ReactNode
  /** Let the child own the whole area: no page scroll, no width cap. */
  fullBleed?: boolean
  children: ReactNode
}

/** Shared frame for the project pages: title bar + scroll area. */
export function PageShell({
  title,
  project,
  badge,
  context,
  actions,
  fullBleed = false,
  children,
}: PageShellProps) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="app-drag flex h-14 shrink-0 items-center gap-3 border-b border-border/60 px-5">
        <div className="app-no-drag flex min-w-0 items-center gap-2">
          <h1 className="truncate text-[14px] leading-5 font-semibold tracking-tight">
            {title}
          </h1>
          {badge ? (
            <Badge
              variant="outline"
              className="shrink-0 px-1.5 py-0.5 font-mono text-[10px] tracking-[0.12em] uppercase"
            >
              {badge}
            </Badge>
          ) : null}
        </div>
        {context !== null ? (
          <span className="hidden items-center gap-1.5 text-[12px] text-muted-foreground md:flex">
            {context !== undefined ? (
              context
            ) : project ? (
              <>
                <span className="text-border">/</span>
                <span className="truncate">{project.name}</span>
                <span className="text-border">·</span>
                <span>{project.provider}</span>
                <span className="text-border">·</span>
                <span className="font-mono">{project.region}</span>
              </>
            ) : (
              <>
                <span className="text-border">/</span>
                <span>No project selected</span>
              </>
            )}
          </span>
        ) : null}
        {actions ? (
          <div className="app-no-drag ml-auto flex shrink-0 items-center gap-2">
            {actions}
          </div>
        ) : null}
      </header>

      {fullBleed ? (
        <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-5xl px-6 py-6">{children}</div>
        </div>
      )}
    </div>
  )
}
