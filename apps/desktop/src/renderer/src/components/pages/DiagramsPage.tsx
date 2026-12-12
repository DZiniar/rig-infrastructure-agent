import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { Project, ProjectDiagram } from '@rig/shared'
import { DiagramViewport } from '@/components/diagrams/DiagramViewport'
import { KIND_LABEL } from '@/components/diagrams/DiagramCanvas'
import { Button } from '@/components/ui/button'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { PageShell } from './PageShell'

export function DiagramsPage({
  project,
  onCreateProject,
  onOpenService,
}: {
  project: Project | null
  onCreateProject?: () => void
  /** Open a diagram node's service in the observability page. */
  onOpenService?: (service: string) => void
}) {
  const [diagrams, setDiagrams] = useState<ProjectDiagram[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)

  // The page is written by the agent only. Diagrams are read from the persisted
  // run log, so they survive a restart and appear here after the agent draws
  // them in chat.
  useEffect(() => {
    if (!project) {
      setDiagrams([])
      return
    }
    let cancelled = false
    void window.rig
      .getProjectDiagrams(project.id)
      .then((list) => {
        if (cancelled) return
        setDiagrams(list)
      })
      .catch((error: unknown) => {
        console.error('Could not load the project diagrams', error)
      })
    return () => {
      cancelled = true
    }
  }, [project?.id])

  if (!project) {
    return (
      <PageShell title="Diagrams" project={null}>
        <div className="flex min-h-[380px]">
          <ProjectEmptyState onCreate={onCreateProject} />
        </div>
      </PageShell>
    )
  }

  const index = Math.max(
    0,
    diagrams.findIndex((entry) => entry.diagram.id === selectedId),
  )
  const current = diagrams[index] ?? null

  const step = (delta: number) => {
    if (diagrams.length < 2) return
    const next = (index + delta + diagrams.length) % diagrams.length
    const entry = diagrams[next]
    if (entry) setSelectedId(entry.diagram.id)
  }

  const actions =
    current && diagrams.length > 0 ? (
      <div className="flex items-center gap-1.5">
        {diagrams.length > 1 ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Previous diagram"
              onClick={() => step(-1)}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </Button>
            <select
              aria-label="Select diagram"
              value={current.diagram.id}
              onChange={(event) => setSelectedId(event.target.value)}
              className="h-8 max-w-[240px] rounded-md border border-border bg-card px-2 text-[12px] text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {diagrams.map((entry, entryIndex) => (
                <option key={entry.diagram.id} value={entry.diagram.id}>
                  {entryIndex + 1}. {entry.diagram.title}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Next diagram"
              onClick={() => step(1)}
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </Button>
            <span className="font-mono text-[11px] text-muted-2">
              {index + 1}/{diagrams.length}
            </span>
          </>
        ) : (
          <span className="max-w-[280px] truncate text-[12px] text-muted-foreground">
            {current.diagram.title}
          </span>
        )}
      </div>
    ) : null

  return (
    <PageShell
      title="Diagrams"
      project={project}
      badge={current ? KIND_LABEL[current.diagram.kind] : null}
      actions={actions}
      fullBleed
    >
      {current ? (
        <DiagramViewport
          key={current.diagram.id}
          diagram={current.diagram}
          onOpenService={onOpenService}
          className="h-full"
        />
      ) : (
        <div className="h-full overflow-y-auto">
          <div className="mx-auto w-full max-w-5xl px-6 py-6">
            <div>
              <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
                Architecture
              </p>
              <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
                Diagrams for {project.name}
              </h2>
              <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
                Flow, class and sequence diagrams the agent saved. There is no
                mock content here: ask the agent to draw a diagram and it
                appears on this page.
              </p>
            </div>
            <div className="mt-5 rounded-xl border border-dashed border-border/70 bg-card/40 px-4 py-5">
              <p className="text-[12px] leading-5 text-muted-foreground">
                Nothing saved yet. Ask the agent for a diagram — for example
                the request flow through a service, the classes in a module or
                the messages between a client, the API and a database — and it
                saves them here.
              </p>
            </div>
          </div>
        </div>
      )}
    </PageShell>
  )
}
