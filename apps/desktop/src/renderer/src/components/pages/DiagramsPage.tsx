import { useEffect, useState } from 'react'
import type { Project, ProjectDiagram } from '@rig/shared'
import { DiagramCard } from '@/components/diagrams/DiagramCard'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { PageShell } from './PageShell'

export function DiagramsPage({
  project,
  onCreateProject,
}: {
  project: Project | null
  onCreateProject?: () => void
}) {
  const [diagrams, setDiagrams] = useState<ProjectDiagram[]>([])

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

  return (
    <PageShell title="Diagrams" project={project}>
      <div className="space-y-6">
        <div>
          <p className="text-[11px] font-medium tracking-[0.12em] text-muted-2 uppercase">
            Architecture
          </p>
          <h2 className="mt-1 text-[22px] leading-7 font-semibold tracking-tight">
            Diagrams for {project.name}
          </h2>
          <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">
            Flow, class and sequence diagrams the agent saved. There is no mock
            content here: ask the agent to draw a diagram and it appears on this
            page.
          </p>
        </div>

        {diagrams.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/70 bg-card/40 px-4 py-5">
            <p className="text-[12px] leading-5 text-muted-foreground">
              Nothing saved yet. Ask the agent for a diagram — for example the
              request flow through a service, the classes in a module or the
              messages between a client, the API and a database — and it saves
              them here.
            </p>
          </div>
        ) : (
          <section>
            <div className="mb-2.5 flex items-center justify-between">
              <h2 className="text-[13px] leading-5 font-semibold">
                Diagrams from the agent
              </h2>
              <span className="font-mono text-[11px] text-muted-2">
                {diagrams.length} saved
              </span>
            </div>
            <div className="grid gap-4 xl:grid-cols-2">
              {diagrams.map((entry) => (
                <DiagramCard
                  key={entry.diagram.id}
                  diagram={entry.diagram}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </PageShell>
  )
}
