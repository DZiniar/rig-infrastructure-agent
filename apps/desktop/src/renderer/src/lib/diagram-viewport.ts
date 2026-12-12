/**
 * Camera for the full-screen diagram canvas.
 *
 * The renderer draws an SVG at its natural size and this transform only moves
 * and scales it, so text stays crisp: a diagram never gets stretched to the
 * window width, which is what `h-auto w-full` would do to a 12px label.
 */

export type ViewportSize = { width: number; height: number }

export type ViewportTransform = {
  /** Offset of the canvas origin from the viewport origin, in screen pixels. */
  x: number
  y: number
  /** 1 is the natural size the layout produced. */
  scale: number
}

/** Never shrink a diagram into unreadable dust. */
export const MIN_SCALE = 0.2
/** Past this a 12px label prints at 36px; there is nothing more to see. */
export const MAX_SCALE = 3
/** Fit never magnifies: a small graph is centred at 100%, not blown up. */
export const FIT_MAX_SCALE = 1
/** Breathing room around the diagram when it is fitted. */
export const FIT_PADDING = 40

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return FIT_MAX_SCALE
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
}

/** Scale and centre `content` inside `viewport`, never above 100%. */
export function fitTransform(
  content: ViewportSize,
  viewport: ViewportSize,
  padding = FIT_PADDING,
): ViewportTransform {
  if (
    content.width <= 0 ||
    content.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return { x: 0, y: 0, scale: FIT_MAX_SCALE }
  }
  const availableWidth = Math.max(1, viewport.width - padding * 2)
  const availableHeight = Math.max(1, viewport.height - padding * 2)
  const scale = clampScale(
    Math.min(
      FIT_MAX_SCALE,
      availableWidth / content.width,
      availableHeight / content.height,
    ),
  )
  return {
    x: (viewport.width - content.width * scale) / 2,
    y: (viewport.height - content.height * scale) / 2,
    scale,
  }
}

/**
 * Zoom by `factor` while the content point under `point` stays under the
 * pointer, which is what every canvas does on ctrl/command + scroll.
 */
export function zoomAt(
  transform: ViewportTransform,
  point: { x: number; y: number },
  factor: number,
): ViewportTransform {
  if (!Number.isFinite(factor) || factor <= 0) return transform
  const scale = clampScale(transform.scale * factor)
  if (scale === transform.scale) return transform
  const ratio = scale / transform.scale
  return {
    x: point.x - (point.x - transform.x) * ratio,
    y: point.y - (point.y - transform.y) * ratio,
    scale,
  }
}

/** Jump to a scale, keeping the content point under `point` in place. */
export function scaleTo(
  transform: ViewportTransform,
  point: { x: number; y: number },
  scale: number,
): ViewportTransform {
  return zoomAt(transform, point, clampScale(scale) / transform.scale)
}

export function panBy(
  transform: ViewportTransform,
  dx: number,
  dy: number,
): ViewportTransform {
  return { ...transform, x: transform.x + dx, y: transform.y + dy }
}
