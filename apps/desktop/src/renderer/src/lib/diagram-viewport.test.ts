import { describe, expect, it } from 'vitest'
import {
  FIT_PADDING,
  MAX_SCALE,
  MIN_SCALE,
  fitTransform,
  panBy,
  scaleTo,
  zoomAt,
} from './diagram-viewport'

const viewport = { width: 1200, height: 800 }

describe('fitTransform', () => {
  it('centres a small diagram at natural size instead of magnifying it', () => {
    const content = { width: 560, height: 452 }
    const transform = fitTransform(content, viewport)
    expect(transform.scale).toBe(1)
    expect(transform.x).toBe((viewport.width - content.width) / 2)
    expect(transform.y).toBe((viewport.height - content.height) / 2)
  })

  it('shrinks a diagram that is taller and wider than the viewport', () => {
    const content = { width: 1600, height: 1400 }
    const transform = fitTransform(content, viewport, FIT_PADDING)
    const expected = Math.min(
      (viewport.width - FIT_PADDING * 2) / content.width,
      (viewport.height - FIT_PADDING * 2) / content.height,
    )
    expect(transform.scale).toBeCloseTo(expected)
    expect(transform.scale).toBeLessThan(1)
  })

  it('keeps fitted content inside the padding on every edge', () => {
    const content = { width: 1000, height: 2000 }
    const transform = fitTransform(content, viewport)
    expect(transform.x).toBeGreaterThanOrEqual(FIT_PADDING - 0.001)
    expect(transform.x + content.width * transform.scale).toBeLessThanOrEqual(
      viewport.width - FIT_PADDING + 0.001,
    )
    expect(transform.y).toBeGreaterThanOrEqual(FIT_PADDING - 0.001)
    expect(transform.y + content.height * transform.scale).toBeLessThanOrEqual(
      viewport.height - FIT_PADDING + 0.001,
    )
  })

  it('never fits below the minimum scale', () => {
    const transform = fitTransform({ width: 100_000, height: 100_000 }, viewport)
    expect(transform.scale).toBe(MIN_SCALE)
  })

  it('returns a sane identity when the viewport has not been measured yet', () => {
    expect(fitTransform({ width: 560, height: 400 }, { width: 0, height: 0 })).toEqual(
      { x: 0, y: 0, scale: 1 },
    )
  })
})

describe('zoomAt', () => {
  it('keeps the content point under the pointer fixed', () => {
    const start = { x: 100, y: 40, scale: 1 }
    const point = { x: 400, y: 300 }
    const contentPoint = {
      x: (point.x - start.x) / start.scale,
      y: (point.y - start.y) / start.scale,
    }
    const zoomed = zoomAt(start, point, 2)
    expect(zoomed.scale).toBe(2)
    expect(zoomed.x + contentPoint.x * zoomed.scale).toBeCloseTo(point.x)
    expect(zoomed.y + contentPoint.y * zoomed.scale).toBeCloseTo(point.y)
  })

  it('round-trips a zoom in and out', () => {
    const start = { x: 12, y: -8, scale: 1.5 }
    const point = { x: 300, y: 200 }
    const there = zoomAt(start, point, 1.4)
    const back = zoomAt(there, point, 1 / 1.4)
    expect(back.x).toBeCloseTo(start.x)
    expect(back.y).toBeCloseTo(start.y)
    expect(back.scale).toBeCloseTo(start.scale)
  })

  it('clamps at the maximum scale', () => {
    const zoomed = zoomAt({ x: 0, y: 0, scale: 2.5 }, { x: 10, y: 10 }, 4)
    expect(zoomed.scale).toBe(MAX_SCALE)
    expect(zoomed.x).toBeCloseTo(10 - 10 * (MAX_SCALE / 2.5))
  })

  it('clamps at the minimum scale and ignores a zero factor', () => {
    expect(zoomAt({ x: 0, y: 0, scale: 0.25 }, { x: 0, y: 0 }, 0.1).scale).toBe(
      MIN_SCALE,
    )
    const start = { x: 0, y: 0, scale: 1 }
    expect(zoomAt(start, { x: 5, y: 5 }, 0)).toBe(start)
  })
})

describe('scaleTo', () => {
  it('jumps to 100% around the given point', () => {
    const start = { x: -60, y: -20, scale: 0.5 }
    const point = { x: 500, y: 400 }
    const contentPoint = {
      x: (point.x - start.x) / start.scale,
      y: (point.y - start.y) / start.scale,
    }
    const reset = scaleTo(start, point, 1)
    expect(reset.scale).toBe(1)
    expect(reset.x + contentPoint.x).toBeCloseTo(point.x)
    expect(reset.y + contentPoint.y).toBeCloseTo(point.y)
  })
})

describe('panBy', () => {
  it('moves the canvas without touching the scale', () => {
    const moved = panBy({ x: 3, y: 4, scale: 2 }, -10, 25)
    expect(moved).toEqual({ x: -7, y: 29, scale: 2 })
  })
})
