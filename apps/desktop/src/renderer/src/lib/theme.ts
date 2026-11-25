import { useCallback, useSyncExternalStore } from 'react'

export type ThemePreference = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'rig-theme'
const preferences: ThemePreference[] = ['system', 'light', 'dark']
const listeners = new Set<() => void>()

function isPreference(value: string | null): value is ThemePreference {
  return value !== null && preferences.includes(value as ThemePreference)
}

export function getThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    return isPreference(stored) ? stored : 'system'
  } catch {
    return 'system'
  }
}

/**
 * Explicit themes put `.light` / `.dark` on <html>; `system` removes both and
 * lets `color-scheme: light dark` follow the OS live.
 */
export function applyTheme(preference: ThemePreference): void {
  const root = document.documentElement
  root.classList.toggle('light', preference === 'light')
  root.classList.toggle('dark', preference === 'dark')
}

/** Called once before the first render so the stored theme wins immediately. */
export function initTheme(): void {
  applyTheme(getThemePreference())
}

export function setThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // A blocked storage should not stop the theme from changing this session.
  }
  applyTheme(preference)
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useTheme(): {
  preference: ThemePreference
  setPreference: (preference: ThemePreference) => void
} {
  const preference = useSyncExternalStore(
    subscribe,
    getThemePreference,
    () => 'system' as const,
  )
  const setPreference = useCallback((next: ThemePreference) => {
    setThemePreference(next)
  }, [])

  return { preference, setPreference }
}
