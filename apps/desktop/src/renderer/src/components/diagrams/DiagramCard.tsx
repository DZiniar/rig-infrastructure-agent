import type { DiagramSpec } from '@rig/shared'
import { cn } from '@/lib/utils'
import {
  GraphDiagram,
  KIND_LABEL,
  NodeDetailsPanel,
  SequenceDiagram,
  useDiagramSelection,
} from './DiagramCanvas'

type DiagramCardProps = {
  diagram: DiagramSpec
  /** Open the selected node's service in the project observability page. */
  onOpenService?: (service: string) => void
  className?: string
}

/**
 * Draw one agent diagram inline, inside chat. The Diagrams page renders the
 * same drawing in a pannable full-screen canvas instead.
 */
export function DiagramCard({
  diagram,
  onOpenService,
  className,
}: DiagramCardProps) {
  const { interaction, selectedNode, panelId, inspectable, close } =
    useDiagramSelection(diagram)

  return (
    <figure
      className={cn(
        'rounded-xl border border-border/70 bg-card px-4 py-3.5',
        className,
      )}
    >
      <figcaption className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-[13px] leading-5 font-semibold">
          {diagram.title}
        </span>
        <span className="ml-auto font-mono text-[10px] tracking-[0.08em] text-muted-2 uppercase">
          {KIND_LABEL[diagram.kind]}
        </span>
      </figcaption>
      {inspectable ? (
        <p className="mb-1.5 text-[11px] leading-4 text-muted-2">
          Select a box for service details.
        </p>
      ) : null}
      {diagram.kind === 'sequence' ? (
        <SequenceDiagram diagram={diagram} interaction={interaction} />
      ) : (
        <GraphDiagram diagram={diagram} interaction={interaction} />
      )}
      {selectedNode ? (
        <NodeDetailsPanel
          node={selectedNode}
          id={panelId}
          onClose={close}
          onOpenService={onOpenService}
        />
      ) : null}
    </figure>
  )
}
