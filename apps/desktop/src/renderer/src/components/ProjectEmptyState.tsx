import { FolderPlus, Network } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ProjectEmptyState({ onCreate }: { onCreate?: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="grid size-12 place-items-center rounded-xl border border-border/60 bg-card/40 text-muted-foreground">
        <Network className="size-5" />
      </div>
      <h2 className="mt-5 text-[16px] leading-6 font-semibold tracking-tight">
        No project selected
      </h2>
      <p className="mt-2 max-w-sm text-[13px] leading-5 text-muted-foreground">
        A project groups infrastructure context, chats and run history for one
        environment.
      </p>
      {onCreate ? (
        <Button type="button" onClick={onCreate} className="mt-5">
          <FolderPlus className="size-4" />
          New project
        </Button>
      ) : null}
    </div>
  )
}
