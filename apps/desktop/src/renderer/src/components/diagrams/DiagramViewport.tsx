import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type FocusEvent as ReactFocusEvent,
} from 'react'
import { Maximize2, Minus, Plus } from 'lucide-react'
import type { DiagramSpec } from '@rig/shared'
import { cn } from '@/lib/utils'
import { fitTransform, panBy, scaleTo, zoomAt } from '@/lib/diagram-viewport'
import { Button } from '@/components/ui/button'
import {
  DiagramDrawing,
  NodeDetailsPanel,
  diagramNaturalSize,
  useDiagramSelection,
} from './DiagramCanvas'

const GRID_SIZE = 24
const gridFloor = 10

/**
 * One diagram on the whole screen: fit on open, then pan and zoom like a
 * canvas. The SVG is drawn at its natural size, so labels stay 12px instead of
 * being stretched to the window.
 */
export function DiagramViewport({
  diagram,
  onOpenService,
  className,
}: {
  diagram: DiagramSpec
  /** Open the selected node's service in the project observability page. */
  onOpenService?: (service: string) => void
  className?: string
}) {
  const { interaction, selectedNode, panelId, close } =
    useDiagramSelection(diagram)
  const content = useMemo(() => diagramNaturalSize(diagram), [diagram])
  const [transform, setTransform] = useState(() => ({
    x: 0,
    y: 0,
    scale: 1,
  }))
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [panning, setPanning] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const sizeRef = useRef(size)
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(
    null,
  )
  // Once the reader moves the camera, a window resize must not yank it back.
  const interactedRef = useRef(false)

  sizeRef.current = size

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect
      if (!box) return
      setSize({ width: box.width, height: box.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // A different diagram starts in the fitted position again.
  useEffect(() => {
    interactedRef.current = false
  }, [diagram.id])

  useEffect(() => {
    if (size.width === 0 || size.height === 0) return
    if (interactedRef.current) return
    setTransform(fitTransform(content, size))
  }, [content, size])

  const fit = useCallback(() => {
    interactedRef.current = true
    setTransform(fitTransform(content, sizeRef.current))
  }, [content])

  const zoomBy = useCallback(
    (factor: number) => {
      interactedRef.current = true
      const point = {
        x: sizeRef.current.width / 2,
        y: sizeRef.current.height / 2,
      }
      setTransform((current) => zoomAt(current, point, factor))
    },
    [],
  )

  const resetZoom = useCallback(() => {
    interactedRef.current = true
    const point = {
      x: sizeRef.current.width / 2,
      y: sizeRef.current.height / 2,
    }
    setTransform((current) => scaleTo(current, point, 1))
  }, [])

  useEffect(() => {
    const element = canvasRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      interactedRef.current = true
      const rect = element.getBoundingClientRect()
      const point = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      }
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * 0.002)
        setTransform((current) => zoomAt(current, point, factor))
        return
      }
      const horizontal =
        event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX
      const vertical =
        event.shiftKey && event.deltaX === 0 ? 0 : event.deltaY
      setTransform((current) => panBy(current, -horizontal, -vertical))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return
    if ((event.target as Element).closest('[data-diagram-node]')) return
    if (event.button === 1) event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    }
    interactedRef.current = true
    setPanning(true)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    drag.x = event.clientX
    drag.y = event.clientY
    setTransform((current) => panBy(current, dx, dy))
  }

  const endPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setPanning(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 120 : 40
    switch (event.key) {
      case '0':
      case 'Home':
        event.preventDefault()
        fit()
        break
      case '1':
        event.preventDefault()
        resetZoom()
        break
      case '+':
      case '=':
        event.preventDefault()
        zoomBy(1.2)
        break
      case '-':
      case '_':
        event.preventDefault()
        zoomBy(1 / 1.2)
        break
      case 'ArrowLeft':
        event.preventDefault()
        setTransform((current) => panBy(current, step, 0))
        break
      case 'ArrowRight':
        event.preventDefault()
        setTransform((current) => panBy(current, -step, 0))
        break
      case 'ArrowUp':
        event.preventDefault()
        setTransform((current) => panBy(current, 0, step))
        break
      case 'ArrowDown':
        event.preventDefault()
        setTransform((current) => panBy(current, 0, -step))
        break
      case 'Escape':
        if (selectedNode) {
          event.preventDefault()
          close()
        }
        break
      default:
        break
    }
  }

  // Keyboard focus can land on a node that the camera pushed off-screen.
  const revealFocusedNode = (event: ReactFocusEvent<HTMLDivElement>) => {
    const target = event.target as Element
    if (!target.closest?.('[data-diagram-node]')) return
    const container = containerRef.current
    if (!container) return
    const box = container.getBoundingClientRect()
    const rect = target.getBoundingClientRect()
    const pad = 32
    let dx = 0
    let dy = 0
    if (rect.left < box.left + pad) dx = box.left + pad - rect.left
    else if (rect.right > box.right - pad) dx = box.right - pad - rect.right
    if (rect.top < box.top + pad) dy = box.top + pad - rect.top
    else if (rect.bottom > box.bottom - pad) dy = box.bottom - pad - rect.bottom
    if (dx !== 0 || dy !== 0) {
      setTransform((current) => panBy(current, dx, dy))
    }
  }

  const dot = Math.max(gridFloor, GRID_SIZE * transform.scale)

  return (
    <div
      ref={containerRef}
      role="region"
      aria-label={`${diagram.title}. Diagram canvas: drag to pan, Ctrl or Command plus scroll to zoom, 0 fits and 1 shows actual size.`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onFocus={revealFocusedNode}
      className={cn(
        'relative h-full w-full overflow-hidden bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'radial-gradient(circle, var(--border) 1px, transparent 1px)',
          backgroundSize: `${dot}px ${dot}px`,
          backgroundPosition: `${transform.x}px ${transform.y}px`,
        }}
      />
      <div
        ref={canvasRef}
        className={cn(
          'absolute inset-0 touch-none select-none',
          panning ? 'cursor-grabbing' : 'cursor-grab',
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onDoubleClick={(event) => {
          if ((event.target as Element).closest('[data-diagram-node]')) return
          fit()
        }}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{
            width: content.width,
            height: content.height,
            transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
          }}
        >
          <DiagramDrawing
            diagram={diagram}
            interaction={interaction}
            natural
          />
        </div>
      </div>

      <p className="pointer-events-none absolute bottom-4 left-1/2 hidden -translate-x-1/2 rounded-md border border-border/60 bg-card/85 px-2.5 py-1 font-mono text-[10px] text-muted-2 backdrop-blur md:block">
        drag to pan · ctrl/⌘ + scroll to zoom · 0 fit · 1 actual size
      </p>

      <div className="absolute right-3 bottom-3 z-20 flex items-center gap-0.5 rounded-lg border border-border/70 bg-card/95 p-1 shadow-lg backdrop-blur">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom out"
          title="Zoom out (−)"
          onClick={() => zoomBy(1 / 1.2)}
        >
          <Minus className="size-3.5" strokeWidth={2} aria-hidden="true" />
        </Button>
        <button
          type="button"
          onClick={resetZoom}
          aria-label="Zoom to 100 percent"
          title="Actual size (1)"
          className="h-8 min-w-12 rounded-md px-1 font-mono text-[11px] tabular-nums text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {Math.round(transform.scale * 100)}%
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom in"
          title="Zoom in (+)"
          onClick={() => zoomBy(1.2)}
        >
          <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
        </Button>
        <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border/70" />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Fit diagram to the screen"
          title="Fit to screen (0)"
          onClick={fit}
        >
          <Maximize2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
        </Button>
      </div>

      {selectedNode ? (
        <div className="absolute inset-x-3 bottom-16 z-10 sm:right-auto sm:bottom-3 sm:max-w-sm">
          <NodeDetailsPanel
            node={selectedNode}
            id={panelId}
            onClose={close}
            onOpenService={onOpenService}
            className="mt-0 max-h-[60vh] overflow-y-auto bg-card/95 shadow-xl backdrop-blur"
          />
        </div>
      ) : null}
    </div>
  )
}
