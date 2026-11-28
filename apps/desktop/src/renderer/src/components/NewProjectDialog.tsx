import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { CreateProjectInput, Environment } from '@rig/shared'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type NewProjectDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (input: CreateProjectInput) => Promise<void>
}

const environments: { value: Environment; label: string; hint: string }[] = [
  { value: 'production', label: 'Production', hint: 'AWS · guarded' },
  { value: 'staging', label: 'Staging', hint: 'GCP · shared' },
  { value: 'development', label: 'Development', hint: 'Local · free' },
]

export function NewProjectDialog({
  open,
  onOpenChange,
  onCreate,
}: NewProjectDialogProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [environment, setEnvironment] = useState<Environment>('development')
  const [directory, setDirectory] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  const reset = () => {
    setName('')
    setDescription('')
    setEnvironment('development')
    setDirectory(null)
    setPicking(false)
    setError(null)
    setPending(false)
  }

  const chooseFolder = async () => {
    setPicking(true)
    setError(null)
    try {
      const picked = await window.rig.pickProjectDirectory()
      if (!picked) return
      setDirectory(picked.path)
      // The folder name is a better first guess than an empty required field.
      setName((current) => current.trim() || picked.name)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not open the folder picker.',
      )
    } finally {
      setPicking(false)
    }
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!name.trim()) {
      setError('Give the project a name.')
      return
    }
    if (!directory) {
      setError('Choose the project folder.')
      return
    }
    setPending(true)
    setError(null)
    try {
      await onCreate({
        name: name.trim(),
        description: description.trim(),
        environment,
        directory,
      })
      reset()
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not create the project.',
      )
      setPending(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            A project groups infrastructure context, chats and run history for
            one environment.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="project-name"
              className="text-[12px] font-medium text-foreground/90"
            >
              Name
            </label>
            <Input
              id="project-name"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="payments-prod"
              maxLength={48}
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-foreground/90">
              Project folder
            </span>
            <button
              type="button"
              onClick={() => void chooseFolder()}
              disabled={picking}
              className="flex w-full items-center gap-2.5 rounded-md border border-input bg-background/60 px-3 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:outline-none disabled:opacity-60"
            >
              <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px]">
                  {directory
                    ? directory.split(/[\\/]/).filter(Boolean).pop()
                    : 'Choose a folder…'}
                </span>
                <span className="mt-0.5 block truncate font-mono text-[9.5px] text-muted-foreground">
                  {directory ?? 'Rig reads agent.md and other context files here'}
                </span>
              </span>
              <span className="shrink-0 text-[11px] text-ring">
                {picking ? 'Opening…' : directory ? 'Change' : 'Browse'}
              </span>
            </button>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="project-description"
              className="text-[12px] font-medium text-foreground/90"
            >
              Description
            </label>
            <Textarea
              id="project-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What lives here, and who owns it?"
              rows={2}
              maxLength={240}
              className="rounded-md border border-input bg-background/60 px-3 py-2 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-foreground/90">
              Environment
            </span>
            <div className="grid grid-cols-3 gap-2">
              {environments.map((option) => {
                const active = option.value === environment
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setEnvironment(option.value)}
                    className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                      active
                        ? 'border-ring/50 bg-ring/10'
                        : 'border-border/70 bg-background/40 hover:bg-accent/60'
                    }`}
                  >
                    <span className="block text-[12px] font-medium">
                      {option.label}
                    </span>
                    <span className="mt-0.5 block font-mono text-[9.5px] text-muted-foreground">
                      {option.hint}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {error && (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-danger-text">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Creating…' : 'Create project'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
