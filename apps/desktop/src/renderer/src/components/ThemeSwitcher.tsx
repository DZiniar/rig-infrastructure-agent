import { Monitor, Moon, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  setThemePreferenceFrom,
  type ThemePreference,
  useTheme,
} from '@/lib/theme'

const options: Array<{
  value: ThemePreference
  label: string
  icon: typeof Sun
}> = [
  { value: 'system', label: 'System theme', icon: Monitor },
  { value: 'light', label: 'Light theme', icon: Sun },
  { value: 'dark', label: 'Dark theme', icon: Moon },
]

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** Three-state appearance switch: follow the OS, force light or force dark. */
export function ThemeSwitcher() {
  const { preference } = useTheme()

  return (
    <div className="flex items-center justify-between px-2 py-1">
      <span className="text-[12px] text-muted-foreground">Theme</span>
      <div
        role="group"
        aria-label="Theme"
        className="flex items-center gap-0.5 rounded-md border border-border/60 bg-background/40 p-0.5"
      >
        {options.map((option) => {
          const active = preference === option.value
          return (
            <button
              key={option.value}
              type="button"
              onClick={(event) =>
                setThemePreferenceFrom(event.currentTarget, option.value)
              }
              aria-label={option.label}
              aria-pressed={active}
              title={option.label}
              className={cn(
                'grid size-6 place-items-center rounded-sm transition-colors',
                focusRing,
                active
                  ? 'bg-sidebar-accent text-sidebar-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <option.icon className="size-3.5" aria-hidden />
            </button>
          )
        })}
      </div>
    </div>
  )
}
