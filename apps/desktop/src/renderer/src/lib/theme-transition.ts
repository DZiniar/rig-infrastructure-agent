import { flushSync } from 'react-dom'

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => {
    ready: Promise<void>
    finished: Promise<void>
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * Swaps the theme behind a circular reveal that grows from the control the
 * user pressed. The browser snapshots the page before and after the swap, and
 * the new snapshot is clipped open over the old one, so the whole UI changes
 * with one motion instead of a hard flip.
 *
 * Only the origin is handed here: the reveal itself is a CSS animation on the
 * snapshot (`::view-transition-new(root)` in index.css), which the browser
 * holds until the new snapshot is ready and runs at a constant speed.
 *
 * Falls back to an instant swap where the View Transitions API is missing and
 * whenever the user asked for reduced motion.
 */
export function runThemeTransition(
  update: () => void,
  origin?: { x: number; y: number },
) {
  const doc = document as ViewTransitionDocument

  if (!doc.startViewTransition || prefersReducedMotion()) {
    update()
    return
  }

  const x = origin?.x ?? window.innerWidth / 2
  const y = origin?.y ?? window.innerHeight / 2
  const root = document.documentElement
  root.style.setProperty('--rig-vt-x', `${x}px`)
  root.style.setProperty('--rig-vt-y', `${y}px`)

  doc
    .startViewTransition(() => {
      flushSync(update)
    })
    .finished.catch(() => undefined)
}
