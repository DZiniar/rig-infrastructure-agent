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
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
]

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** Single appearance toggle: click to cycle system → light → dark. */
export function ThemeSwitcher() {
  const { preference } = useTheme()
  const index = options.findIndex((option) => option.value === preference)
  const current = options[index === -1 ? 0 : index]!
  const next = options[((index === -1 ? 0 : index) + 1) % options.length]!

  return (
    <button
      type="button"
      onClick={(event) =>
        setThemePreferenceFrom(event.currentTarget, next.value)
      }
      aria-label={`Theme: ${current.label}. Switch to ${next.label}.`}
      title={`Switch to ${next.label} theme`}
      className={cn(
        'group flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] leading-5 font-medium transition-colors',
        focusRing,
        'text-sidebar-foreground/75 hover:bg-sidebar-accent/50 hover:text-sidebar-foreground',
      )}
    >
      <current.icon
        className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground"
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate">Theme</span>
      <span className="text-[11px] text-muted-2">{current.label}</span>
    </button>
  )
}
