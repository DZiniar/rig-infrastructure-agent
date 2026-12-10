import type { ReactNode } from 'react'
import { Check, Monitor, Moon, Sun, UserRound } from 'lucide-react'
import type { Account, AppInfo } from '@rig/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  setThemePreferenceFrom,
  type ThemePreference,
  useTheme,
} from '@/lib/theme'
import { cn } from '@/lib/utils'
import { PageShell } from './PageShell'

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

const themes: Array<{
  value: ThemePreference
  label: string
  hint: string
  icon: typeof Sun
}> = [
  {
    value: 'system',
    label: 'System',
    hint: 'Follow the operating system',
    icon: Monitor,
  },
  {
    value: 'light',
    label: 'Light',
    hint: 'Always use light colors',
    icon: Sun,
  },
  {
    value: 'dark',
    label: 'Dark',
    hint: 'Always use dark colors',
    icon: Moon,
  },
]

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

function Panel({
  title,
  hint,
  aside,
  children,
}: {
  title: string
  hint: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="rounded-xl border border-border/70 bg-card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] leading-5 font-semibold">{title}</h2>
          <p className="mt-0.5 text-[11px] leading-4 text-muted-2">{hint}</p>
        </div>
        {aside}
      </div>
      <div className="mt-3.5">{children}</div>
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate font-mono text-[12px]">{children}</dd>
    </div>
  )
}

export function SettingsPage({
  appInfo,
  account,
  onManageAccount,
}: {
  appInfo: AppInfo | null
  account: Account
  onManageAccount: () => void
}) {
  const { preference } = useTheme()
  const live = appInfo?.runtime === 'live'

  return (
    <PageShell title="Settings" project={null} badge={null} context={null}>
      <div className="space-y-6">
        <div>
          <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
            Preferences
          </p>
          <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
            Make Rig yours
          </h2>
          <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
            Appearance is stored on this device. The runtime details are
            read-only and come from the desktop process.
          </p>
        </div>

        <Panel
          title="Appearance"
          hint="Choose how the interface looks"
        >
          <div
            role="radiogroup"
            aria-label="Appearance"
            className="grid gap-2 sm:grid-cols-3"
          >
            {themes.map((option) => {
              const active = preference === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={(event) =>
                    setThemePreferenceFrom(event.currentTarget, option.value)
                  }
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors',
                    focusRing,
                    active
                      ? 'border-ring/60 bg-ring/5'
                      : 'border-border/70 hover:bg-secondary/30',
                  )}
                >
                  <span
                    className={cn(
                      'grid size-7 shrink-0 place-items-center rounded-md border border-border/60 bg-background/40',
                      active ? 'text-ring' : 'text-muted-foreground',
                    )}
                  >
                    <option.icon className="size-3.5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[12.5px] leading-4 font-medium">
                      {option.label}
                      {active ? (
                        <Check className="size-3 text-ring" aria-hidden />
                      ) : null}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-4 text-muted-2">
                      {option.hint}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </Panel>

        <Panel
          title="Agent runtime"
          hint="Where replies come from"
          aside={
            <Badge variant={live ? 'success' : 'outline'}>
              {live ? 'LIVE' : 'MOCK'}
            </Badge>
          }
        >
          <dl className="space-y-2.5">
            <Row label="Runtime">{live ? 'Python service' : 'Deterministic mock'}</Row>
            <Row label="Model">{appInfo?.model ?? 'Not configured'}</Row>
            <Row label="Platform">{appInfo?.platform ?? 'Unknown'}</Row>
            <Row label="Version">{appInfo?.version ?? '0.1.0'}</Row>
          </dl>
        </Panel>

        <Panel
          title="Account"
          hint="Identity used for projects, chats and run history"
          aside={
            <Badge
              variant={account.isAdmin ? 'success' : 'outline'}
              className={account.isAdmin ? 'font-mono text-[10px] uppercase' : 'text-[10px] uppercase'}
            >
              {account.isAdmin ? 'Admin' : 'Member'}
            </Badge>
          }
        >
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-secondary font-mono text-[12px] text-ring">
              {initials(account.user.name)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] leading-5 font-medium">
                {account.user.name}
              </p>
              <p className="truncate text-[11px] leading-4 text-muted-foreground">
                {account.user.email}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onManageAccount}
            >
              <UserRound className="size-3.5" />
              Manage account
            </Button>
          </div>
        </Panel>
      </div>
    </PageShell>
  )
}
