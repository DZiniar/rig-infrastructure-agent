import { useState } from 'react'
import { LogOut, ShieldCheck, UserRound } from 'lucide-react'
import type { Account } from '@rig/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

type AccountDialogProps = {
  account: Account
  open: boolean
  onOpenChange: (open: boolean) => void
  onSignOut: () => Promise<void> | void
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || 'R'
  )
}

function formatDate(value: string | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(date)
}

export function AccountDialog({
  account,
  open,
  onOpenChange,
  onSignOut,
}: AccountDialogProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setError(null)
      setBusy(false)
    }
    onOpenChange(next)
  }

  const signOut = async () => {
    setError(null)
    setBusy(true)
    try {
      await onSignOut()
      handleOpenChange(false)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not sign out.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Account</DialogTitle>
          <DialogDescription>
            Manage the identity Rig uses for projects, chats and run history.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-3 rounded-lg border border-border/70 bg-background/50 p-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-secondary font-mono text-[12px] text-ring">
            {initials(account.user.name)}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <strong className="truncate text-[13.5px] font-medium">
                {account.user.name}
              </strong>
              {account.isAdmin ? (
                <Badge
                  variant="outline"
                  className="border-ring/40 px-1.5 py-0 font-mono text-[9px] text-ring"
                >
                  <ShieldCheck className="mr-1 size-2.5" />
                  ADMIN
                </Badge>
              ) : (
                <Badge variant="outline" className="px-1.5 py-0 text-[9px]">
                  MEMBER
                </Badge>
              )}
            </div>
            <p className="truncate text-[11.5px] text-muted-foreground">
              {account.user.email}
            </p>
          </div>
          <UserRound className="size-4 shrink-0 text-muted-foreground/60" />
        </div>

        <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12px]">
          <dt className="text-muted-foreground">Role</dt>
          <dd>{account.isAdmin ? 'Admin' : 'Member'}</dd>
          <dt className="text-muted-foreground">Member since</dt>
          <dd>{formatDate(account.user.createdAt)}</dd>
          <dt className="text-muted-foreground">Session expires</dt>
          <dd>{formatDate(account.session.expiresAt)}</dd>
        </dl>

        {error ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-danger-text">
            {error}
          </p>
        ) : null}

        <DialogFooter className="sm:justify-between">
          <p className="self-center text-[11px] text-muted-foreground/70">
            Signing out returns to the login screen.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => void signOut()}
            disabled={busy}
          >
            <LogOut className="size-3.5" />
            {busy ? 'Signing out…' : 'Sign out'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
