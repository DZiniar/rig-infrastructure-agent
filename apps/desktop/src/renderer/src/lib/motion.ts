/**
 * Shared motion values for the renderer. A component picks a role instead of a
 * raw number, so every theme switch uses the same timing.
 */
export const SETTLE_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)'

export const durations = {
  /** The circular reveal behind a theme change. */
  theme: 520,
  /** The sun/moon glyph swap inside the theme toggle. */
  themeGlyph: 480,
  /** A glyph fading out before its replacement arrives. */
  themeFade: 240,
  /** Lead time before the incoming glyph starts. */
  themeLead: 90,
  /** Sun rays settling after a hover. */
  themeRays: 620,
} as const

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * Ends an animation without leaving it in effect: the final frame is written
 * as inline styles, then the effect is cancelled. Cancelling alone would drop
 * the element back to its pre-animation state, and keeping `fill: 'forwards'`
 * leaves an effect that later writes have to fight.
 */
export function settleAnimation(animation: Animation): void {
  animation.finished
    .then(() => {
      animation.commitStyles()
      animation.cancel()
    })
    .catch(() => undefined)
}
