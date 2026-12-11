import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  resolveTheme,
  setThemePreference,
  setThemePreferenceFrom,
  type ThemePreference,
} from './theme'
import { runThemeTransition } from './theme-transition'

type FakeElement = {
  getBoundingClientRect: () => {
    left: number
    top: number
    width: number
    height: number
  }
}

type FakeTransition = {
  ready: Promise<void>
  finished: Promise<void>
}

function fakeClassList() {
  const classes = new Set<string>()
  return {
    classes,
    toggle(name: string, force?: boolean) {
      const next = force ?? !classes.has(name)
      if (next) classes.add(name)
      else classes.delete(name)
      return next
    },
  }
}

function installDom(options: {
  reducedMotion?: boolean
  startViewTransition?: (update: () => void) => FakeTransition
  storage?: Map<string, string>
} = {}) {
  const classes = fakeClassList()
  const style = new Map<string, string>()
  const storage = options.storage ?? new Map<string, string>()

  const documentElement = {
    classList: classes,
    style: {
      setProperty(name: string, value: string) {
        style.set(name, value)
      },
    },
  }

  const doc = {
    documentElement,
    startViewTransition: options.startViewTransition,
  }

  const win = {
    innerWidth: 1024,
    innerHeight: 768,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    },
    matchMedia: (query: string) => ({
      matches:
        Boolean(options.reducedMotion) &&
        query === '(prefers-reduced-motion: reduce)',
      media: query,
    }),
  }

  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)

  return { classes, style, storage, doc, win }
}

function button(rect: {
  left: number
  top: number
  width: number
  height: number
}): Element {
  return { getBoundingClientRect: () => rect } as unknown as Element
}

function transitionMock(finished: Promise<void> = Promise.resolve()) {
  const start = vi.fn((update: () => void): FakeTransition => {
    update()
    return { ready: Promise.resolve(), finished }
  })
  return { start }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('runThemeTransition', () => {
  it('updates immediately when View Transitions are missing', () => {
    installDom()
    const update = vi.fn()

    runThemeTransition(update, { x: 10, y: 20 })

    expect(update).toHaveBeenCalledTimes(1)
  })

  it('updates immediately without setting the origin when reduced motion is on', () => {
    const { start } = transitionMock()
    const { style } = installDom({
      reducedMotion: true,
      startViewTransition: start,
    })
    const update = vi.fn()

    runThemeTransition(update, { x: 10, y: 20 })

    expect(update).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
    expect(style.size).toBe(0)
  })

  it('starts a transition from the pressed control centre', () => {
    const { start } = transitionMock()
    const { style } = installDom({ startViewTransition: start })
    const update = vi.fn()

    runThemeTransition(update, { x: 40, y: 60 })

    expect(start).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledTimes(1)
    expect(style.get('--rig-vt-x')).toBe('40px')
    expect(style.get('--rig-vt-y')).toBe('60px')
  })

  it('falls back to the viewport centre without an origin', () => {
    const { start } = transitionMock()
    const { style } = installDom({ startViewTransition: start })

    runThemeTransition(vi.fn())

    expect(style.get('--rig-vt-x')).toBe('512px')
    expect(style.get('--rig-vt-y')).toBe('384px')
  })

  it('swallows a rejected finished promise', async () => {
    const { start } = transitionMock(Promise.reject(new Error('skipped')))
    installDom({ startViewTransition: start })

    expect(() => runThemeTransition(vi.fn())).not.toThrow()
    await Promise.resolve()
  })
})

describe('setThemePreferenceFrom', () => {
  const cases: Array<[ThemePreference, string]> = [
    ['dark', 'dark'],
    ['light', 'light'],
    ['system', 'system'],
  ]

  it.each(cases)('persists %s and applies the class', (preference, stored) => {
    const { start } = transitionMock()
    const { classes, storage } = installDom({ startViewTransition: start })

    setThemePreferenceFrom(
      button({ left: 0, top: 0, width: 20, height: 20 }),
      preference,
    )

    expect(storage.get('rig-theme')).toBe(stored)
    expect(classes.classes.has('dark')).toBe(preference === 'dark')
    expect(classes.classes.has('light')).toBe(preference === 'light')
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('reveals from the pressed control centre', () => {
    const { start } = transitionMock()
    const { style } = installDom({ startViewTransition: start })

    setThemePreferenceFrom(
      button({ left: 100, top: 40, width: 24, height: 24 }),
      'dark',
    )

    expect(style.get('--rig-vt-x')).toBe('112px')
    expect(style.get('--rig-vt-y')).toBe('52px')
  })

  it('still updates the theme without View Transitions', () => {
    const { classes, storage } = installDom()

    setThemePreferenceFrom(
      button({ left: 0, top: 0, width: 10, height: 10 }),
      'light',
    )

    expect(storage.get('rig-theme')).toBe('light')
    expect(classes.classes.has('light')).toBe(true)
  })
})

describe('resolveTheme', () => {
  it('follows the OS for the system preference', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })

  it('keeps an explicit preference regardless of the OS', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
  })
})

describe('setThemePreference', () => {
  it('applies the stored preference immediately', () => {
    const { classes, storage } = installDom()

    setThemePreference('dark')

    expect(storage.get('rig-theme')).toBe('dark')
    expect(classes.classes.has('dark')).toBe(true)
    expect(classes.classes.has('light')).toBe(false)
  })
})
