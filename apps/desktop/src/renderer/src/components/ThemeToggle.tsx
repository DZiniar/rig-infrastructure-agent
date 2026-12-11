import { useLayoutEffect, useRef } from 'react'
import {
  setThemePreferenceFrom,
  useTheme,
  type ThemePreference,
} from '@/lib/theme'
import {
  durations,
  prefersReducedMotion,
  SETTLE_EASE,
  settleAnimation,
} from '@/lib/motion'
import { cn } from '@/lib/utils'

type ThemeToggleProps = {
  size?: 'small' | 'medium'
}

const SUN_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315]
const MOON_PATH =
  'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'

/** How far a glyph turns and shrinks while it leaves the slot. */
const EXIT_ANGLE = 70
const EXIT_SCALE = 0.5
const SWAP_DURATION = durations.themeGlyph
const FADE_DURATION = durations.themeFade
const INCOMING_DELAY = durations.themeLead

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/**
 * One-tap switch between light and dark. It always resolves to an explicit
 * choice, so a user who was following the system becomes the source of truth.
 *
 * The sun and the moon are two glyphs in the same slot: the outgoing one
 * rotates away and shrinks, the incoming one spins in, so the switch reads as
 * one motion rather than an instant icon swap. Both glyphs are animated from a
 * layout effect, and the same approach drives the page reveal in
 * `runThemeTransition`.
 */
export function ThemeToggle({ size = 'medium' }: ThemeToggleProps) {
  const { mode } = useTheme()
  const dark = mode === 'dark'
  const next: ThemePreference = dark ? 'light' : 'dark'
  const glyph = size === 'small' ? 18 : 20

  const sunRef = useRef<HTMLSpanElement>(null)
  const moonRef = useRef<HTMLSpanElement>(null)
  const raysRef = useRef<SVGGElement>(null)
  const firstRun = useRef(true)
  const glyphAnimations = useRef<Animation[]>([])
  const raysAnimation = useRef<Animation | null>(null)

  useLayoutEffect(() => {
    const sun = sunRef.current
    const moon = moonRef.current
    if (!sun || !moon) return

    // A fast second toggle must replace the running swap, not stack on it.
    glyphAnimations.current.forEach((animation) => animation.cancel())
    glyphAnimations.current = []

    const still = firstRun.current || prefersReducedMotion()
    firstRun.current = false

    // The visible glyph points up and is opaque; the hidden one keeps the
    // angle it will spin back from.
    glyphAnimations.current = [
      ...updateGlyph(sun, !dark, -EXIT_ANGLE, still, INCOMING_DELAY),
      ...updateGlyph(moon, dark, EXIT_ANGLE, still, INCOMING_DELAY),
    ]

    return () => {
      glyphAnimations.current.forEach((animation) => animation.cancel())
    }
  }, [dark])

  const spin = (angle: number) => {
    raysAnimation.current?.cancel()
    raysAnimation.current = spinRays(raysRef.current, angle)
  }

  return (
    <button
      type="button"
      onClick={(event) =>
        setThemePreferenceFrom(event.currentTarget, next)
      }
      onMouseEnter={() => spin(45)}
      onMouseLeave={() => spin(0)}
      aria-label={`Switch to ${next} mode`}
      title={`Switch to ${next} mode`}
      className={cn(
        'grid shrink-0 place-items-center rounded-md border border-transparent text-muted-foreground transition-colors hover:border-border/70 hover:bg-sidebar-accent/60 hover:text-foreground',
        focusRing,
        size === 'small' ? 'size-7' : 'size-8',
      )}
    >
      <span
        className="relative block"
        style={{ width: glyph, height: glyph }}
      >
        <span
          ref={sunRef}
          className="absolute inset-0 block origin-center"
        >
          <svg
            viewBox="0 0 24 24"
            width={glyph}
            height={glyph}
            aria-hidden="true"
            style={{ display: 'block' }}
          >
            <g ref={raysRef} style={{ transformOrigin: '12px 12px' }}>
              {SUN_ANGLES.map((angle) => (
                <line
                  key={angle}
                  x1="12"
                  y1="3"
                  x2="12"
                  y2="5.4"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  transform={`rotate(${angle} 12 12)`}
                />
              ))}
            </g>
            <circle cx="12" cy="12" r="4.4" fill="currentColor" />
          </svg>
        </span>

        <span
          ref={moonRef}
          className="absolute inset-0 block origin-center"
        >
          <svg
            viewBox="0 0 24 24"
            width={glyph}
            height={glyph}
            aria-hidden="true"
            style={{ display: 'block' }}
          >
            <path
              d={MOON_PATH}
              fill="currentColor"
              stroke="currentColor"
              strokeWidth="0.6"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </span>
    </button>
  )
}

function updateGlyph(
  element: HTMLSpanElement,
  visible: boolean,
  exitAngle: number,
  still: boolean,
  incomingDelay: number,
): Animation[] {
  const angle = visible ? 0 : exitAngle
  const scale = visible ? 1 : EXIT_SCALE
  const opacity = visible ? 1 : 0

  if (still) {
    setGlyph(element, angle, scale, opacity)
    return []
  }

  // The glyph that leaves starts at once; the one that arrives waits for the
  // other to be mostly gone, so the two never read as a double image.
  return animateGlyph(element, angle, scale, opacity, visible ? incomingDelay : 0)
}

function setGlyph(
  element: HTMLSpanElement,
  angle: number,
  scale: number,
  opacity: number,
) {
  element.style.transform =
    angle === 0 && scale === 1 ? 'none' : `rotate(${angle}deg) scale(${scale})`
  element.style.opacity = `${opacity}`
}

/**
 * Rotate + scale run for the full swap, while opacity finishes earlier so the
 * two glyphs cross-fade instead of both being half-visible for the whole move.
 */
function animateGlyph(
  element: HTMLSpanElement,
  angle: number,
  scale: number,
  opacity: number,
  delay: number,
): Animation[] {
  const style = getComputedStyle(element)

  const move = element.animate(
    [
      { transform: style.transform },
      { transform: `rotate(${angle}deg) scale(${scale})` },
    ],
    {
      duration: SWAP_DURATION,
      delay,
      easing: SETTLE_EASE,
      fill: 'backwards',
    },
  )

  const fade = element.animate([{ opacity: style.opacity }, { opacity }], {
    duration: FADE_DURATION,
    delay,
    easing: 'ease-out',
    fill: 'backwards',
  })

  settleAnimation(move)
  settleAnimation(fade)

  return [move, fade]
}

/** The sun rays turn a little further out while the button is hovered. */
function spinRays(rays: SVGGElement | null, angle: number): Animation | null {
  if (!rays || prefersReducedMotion()) return null
  const animation = rays.animate(
    [
      { transform: getComputedStyle(rays).transform },
      { transform: `rotate(${angle}deg)` },
    ],
    { duration: durations.themeRays, easing: SETTLE_EASE, fill: 'backwards' },
  )
  settleAnimation(animation)
  return animation
}
