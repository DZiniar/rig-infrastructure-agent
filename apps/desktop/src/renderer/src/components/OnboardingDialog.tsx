import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  FileCheck2,
  FilePlus2,
  FolderOpen,
  Loader2,
  Sparkles,
} from 'lucide-react'
import type { OnboardingStatus, Project } from '@rig/shared'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'

type OnboardingDialogProps = {
  project: Project | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onProjectUpdated: (project: Project) => void
}

type OnboardingStep = 'files' | 'access'

/**
 * Two-step first-run setup for a project folder. Step one scans for context
 * files and can create the missing ones; step two is a required description of
 * how to run and reach the app. The dialog cannot be dismissed until step two
 * is saved.
 */
export function OnboardingDialog({
  project,
  open,
  onOpenChange,
  onProjectUpdated,
}: OnboardingDialogProps) {
  const [step, setStep] = useState<OnboardingStep>('files')
  const [status, setStatus] = useState<OnboardingStatus | null>(null)
  const [notes, setNotes] = useState('')
  const [loading, setLoading] = useState(false)
  const [busyFile, setBusyFile] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const projectId = project?.id ?? null

  useEffect(() => {
    if (!open || !projectId) return
    setStep('files')
    setNotes(project?.accessNotes ?? '')
    setError(null)
    setStatus(null)
    setLoading(true)
    void window.rig
      .inspectProject(projectId)
      .then(setStatus)
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error ? cause.message : 'Could not scan the folder.',
        )
      })
      .finally(() => setLoading(false))
    // The folder is re-scanned whenever the dialog opens for another project.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId])

  if (!project) return null

  const directory = status?.directory ?? project.directory
  const directoryReady = Boolean(directory && status?.directoryExists)
  const missing = status?.files.filter((file) => !file.exists) ?? []

  const attachFolder = async () => {
    setPicking(true)
    setError(null)
    try {
      const picked = await window.rig.pickProjectDirectory()
      if (!picked) return
      const updated = await window.rig.updateProject(project.id, {
        directory: picked.path,
      })
      onProjectUpdated(updated)
      setStatus(await window.rig.inspectProject(project.id))
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not attach the folder.',
      )
    } finally {
      setPicking(false)
    }
  }

  const createFile = async (file: string) => {
    setBusyFile(file)
    setError(null)
    try {
      setStatus(await window.rig.createProjectFile(project.id, file))
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not create the file.',
      )
    } finally {
      setBusyFile(null)
    }
  }

  const createMissing = async () => {
    setBusyFile('*')
    setError(null)
    try {
      for (const file of missing) {
        await window.rig.createProjectFile(project.id, file.name)
      }
      setStatus(await window.rig.inspectProject(project.id))
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not create the files.',
      )
    } finally {
      setBusyFile(null)
    }
  }

  const finish = async () => {
    if (!notes.trim()) {
      setError('Describe how to run and reach the app first.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const updated = await window.rig.updateProject(project.id, {
        accessNotes: notes,
        complete: true,
      })
      onProjectUpdated(updated)
      onOpenChange(false)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not save the setup.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Setup is mandatory: Escape and overlay clicks do not close it.
        if (next) onOpenChange(true)
      }}
    >
      <DialogContent hideClose className="max-w-xl gap-4 p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="grid size-7 place-items-center rounded-md border border-ring/40 bg-ring/10 text-ring">
              <Sparkles className="size-4" />
            </span>
            Set up {project.name}
          </DialogTitle>
          <DialogDescription>
            {step === 'files'
              ? 'Check the context files the agent reads, then describe how to reach the app.'
              : 'Tell Rig how the app starts and how you get in. This step is required.'}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 text-[11px] font-medium">
          <span
            className={step === 'files' ? 'text-ring' : 'text-muted-foreground'}
          >
            1 · Context files
          </span>
          <ChevronRight className="size-3 text-muted-foreground/50" />
          <span
            className={step === 'access' ? 'text-ring' : 'text-muted-foreground'}
          >
            2 · Access instructions
          </span>
        </div>

        {step === 'files' ? (
          <div className="space-y-4">
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[12px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                  Project folder
                </h3>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void attachFolder()}
                  disabled={picking}
                  className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  {picking ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="size-3.5" />
                  )}
                  {directory ? 'Change' : 'Choose folder'}
                </Button>
              </div>
              <div
                className={cn(
                  'flex items-start gap-2.5 rounded-md border px-3 py-2',
                  directoryReady
                    ? 'border-ring/35 bg-ring/5'
                    : 'border-warn/35 bg-warn/5',
                )}
              >
                {directoryReady ? (
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ring" />
                ) : (
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
                )}
                <div className="min-w-0">
                  <p className="truncate font-mono text-[11px]">
                    {directory ?? 'No folder attached yet'}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                    {directoryReady
                      ? 'Folder is available. Rig can read and create context files here.'
                      : 'Pick an existing folder so Rig can scan and create files.'}
                  </p>
                </div>
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-[12px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                  Agent context
                </h3>
                {missing.length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void createMissing()}
                    disabled={busyFile !== null || !directoryReady}
                    className="h-7 px-2 text-[11px]"
                  >
                    {busyFile === '*' ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <FilePlus2 className="size-3.5" />
                    )}
                    Create all missing
                  </Button>
                ) : null}
              </div>

              {loading ? (
                <p className="flex items-center gap-2 rounded-md border border-border/60 px-3 py-3 text-[12px] text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  Scanning the folder…
                </p>
              ) : (
                <div className="divide-y divide-border/60 overflow-hidden rounded-md border border-border/60">
                  {status?.files.map((file) => (
                    <div
                      key={file.name}
                      className="flex items-center gap-3 px-3 py-2"
                    >
                      {file.exists ? (
                        <FileCheck2 className="size-4 shrink-0 text-ring" />
                      ) : (
                        <FilePlus2 className="size-4 shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="font-mono text-[12px]">{file.name}</p>
                        <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
                          {file.description}
                        </p>
                      </div>
                      {file.exists ? (
                        <span className="shrink-0 rounded-sm border border-ring/30 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-ring uppercase">
                          Ready
                        </span>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => void createFile(file.name)}
                          disabled={busyFile !== null || !directoryReady}
                          className="h-7 shrink-0 px-2 text-[11px]"
                        >
                          {busyFile === file.name ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <FilePlus2 className="size-3.5" />
                          )}
                          Create
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {status && missing.length === 0 ? (
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <CheckCircle2 className="size-3.5 text-ring" />
                  All context files are present.
                </p>
              ) : null}
            </section>

            {error ? (
              <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-danger-text">
                {error}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-md border border-ring/35 bg-ring/5 px-3 py-2 text-[11px] text-muted-foreground">
              <CheckCircle2 className="size-3.5 shrink-0 text-ring" />
              <span className="min-w-0 truncate font-mono">{directory}</span>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="project-access-notes"
                className="flex items-center justify-between gap-3"
              >
                <span className="text-[12px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                  How to run and reach the app
                </span>
                <span className="text-[10px] font-medium tracking-wide text-warn uppercase">
                  Required
                </span>
              </label>
              <Textarea
                id="project-access-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                rows={7}
                maxLength={4000}
                autoFocus
                placeholder={
                  'ssh deploy@203.0.113.10\nmake up\nthen open http://203.0.113.10:8080\n\nAdd accounts, VPN or other access notes the agent should know.'
                }
                className="rounded-md border border-input bg-background/60 px-3 py-2 font-mono text-[12px] leading-5 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
              />
              <p className="text-[11px] leading-4 text-muted-foreground">
                The agent sees this as project context. Write the exact commands,
                URLs and the way a teammate signs in.
              </p>
            </div>

            {error ? (
              <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-danger-text">
                {error}
              </p>
            ) : null}
          </div>
        )}

        <DialogFooter className="items-center sm:justify-between">
          <p className="text-[11px] text-muted-foreground">
            Step {step === 'files' ? '1' : '2'} of 2
          </p>
          <div className="flex gap-2">
            {step === 'access' ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setStep('files')}
                disabled={saving}
              >
                Back
              </Button>
            ) : null}
            {step === 'files' ? (
              <Button
                type="button"
                onClick={() => {
                  setError(null)
                  setStep('access')
                }}
                disabled={loading || !directoryReady}
              >
                Continue
                <ChevronRight className="size-4" />
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => void finish()}
                disabled={saving || !notes.trim() || !directoryReady}
              >
                {saving ? 'Saving…' : 'Save & finish'}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
