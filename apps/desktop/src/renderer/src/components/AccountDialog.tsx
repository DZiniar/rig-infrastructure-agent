import { useState, type FormEvent } from 'react'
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
import { Input } from '@/components/ui/input'

type AccountDialogProps = {
  account: Account | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onAccountChange: (account: Account) => Promise<void> | void
}

type Mode = 'signin' | 'signup'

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
  onAccountChange,
}: AccountDialogProps) {
  const [mode, setMode] = useState<Mode>('signin')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const isGuest = account?.user.isAnonymous ?? true

  const resetFeedback = () => {
    setError(null)
    setNotice(null)
  }

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      resetFeedback()
      setPassword('')
      setBusy(false)
    }
    onOpenChange(next)
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    resetFeedback()

    if (mode === 'signup' && name.trim().length < 2) {
      setError('Enter your name.')
      return
    }
    if (!email.trim() || !password) {
      setError('Email and password are required.')
      return
    }

    setBusy(true)
    try {
      const next =
        mode === 'signup'
          ? await window.rig.signUp({
              name: name.trim(),
              email: email.trim(),
              password,
            })
          : await window.rig.signIn({
              email: email.trim(),
              password,
            })
      await onAccountChange(next)
      setName('')
      setEmail('')
      setPassword('')
      setNotice(`Signed in as ${next.user.email}.`)
      handleOpenChange(false)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not complete sign-in.',
      )
    } finally {
      setBusy(false)
    }
  }

  const signOut = async (openSignIn: boolean) => {
    resetFeedback()
    setBusy(true)
    try {
      const next = await window.rig.signOut()
      await onAccountChange(next)
      setMode('signin')
      setPassword('')
      if (openSignIn) {
        setNotice('Signed out. Sign in with another account below.')
      } else {
        setNotice('Signed out. You are now in a guest workspace.')
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not sign out.',
      )
    } finally {
      setBusy(false)
    }
  }

  const useDemo = () => {
    if (!account?.demo) return
    setMode('signin')
    setEmail(account.demo.email)
    setPassword(account.demo.password)
    resetFeedback()
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Account</DialogTitle>
          <DialogDescription>
            Manage the identity Rig uses for projects, chats and run history.
          </DialogDescription>
        </DialogHeader>

        {!account ? (
          <p className="text-[13px] text-muted-foreground">
            Loading the account…
          </p>
        ) : (
          <>
            <div className="flex items-center gap-3 rounded-lg border border-border/70 bg-background/50 p-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-secondary font-mono text-[12px] text-ring">
                {initials(account.user.name)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <strong className="truncate text-[13.5px] font-medium">
                    {account.user.name}
                  </strong>
                  {isGuest ? (
                    <Badge
                      variant="outline"
                      className="px-1.5 py-0 text-[9px]"
                    >
                      GUEST
                    </Badge>
                  ) : account.isAdmin ? (
                    <Badge
                      variant="outline"
                      className="border-ring/40 px-1.5 py-0 font-mono text-[9px] text-ring"
                    >
                      <ShieldCheck className="mr-1 size-2.5" />
                      ADMIN
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className="px-1.5 py-0 text-[9px]"
                    >
                      MEMBER
                    </Badge>
                  )}
                </div>
                <p className="truncate text-[11.5px] text-muted-foreground">
                  {isGuest ? 'Local guest account' : account.user.email}
                </p>
              </div>
              <UserRound className="size-4 shrink-0 text-muted-foreground/60" />
            </div>

            {notice ? (
              <p className="rounded-md border border-ring/25 bg-ring/10 px-3 py-2 text-[12px] text-emerald-200">
                {notice}
              </p>
            ) : null}

            {isGuest ? (
              <>
                <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                  This workspace is tied to a throwaway guest account. Sign in
                  or create an account to keep the projects and chats you
                  already have.
                </p>

                <div
                  role="tablist"
                  aria-label="Account action"
                  className="grid grid-cols-2 gap-1 rounded-md border border-border/70 bg-background/40 p-1"
                >
                  {(
                    [
                      ['signin', 'Sign in'],
                      ['signup', 'Create account'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      aria-selected={mode === value}
                      onClick={() => {
                        setMode(value)
                        resetFeedback()
                      }}
                      className={`rounded px-2 py-1.5 text-[12px] transition-colors ${
                        mode === value
                          ? 'bg-secondary text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <form onSubmit={submit} className="space-y-3">
                  {mode === 'signup' ? (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="account-name"
                        className="text-[12px] font-medium text-foreground/90"
                      >
                        Name
                      </label>
                      <Input
                        id="account-name"
                        autoComplete="name"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        placeholder="Ada Lovelace"
                        minLength={2}
                        required
                      />
                    </div>
                  ) : null}

                  <div className="space-y-1.5">
                    <label
                      htmlFor="account-email"
                      className="text-[12px] font-medium text-foreground/90"
                    >
                      Email
                    </label>
                    <Input
                      id="account-email"
                      type="email"
                      autoComplete="username"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                      placeholder="you@example.com"
                      required
                      autoFocus
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="account-password"
                      className="text-[12px] font-medium text-foreground/90"
                    >
                      Password
                    </label>
                    <Input
                      id="account-password"
                      type="password"
                      autoComplete={
                        mode === 'signup'
                          ? 'new-password'
                          : 'current-password'
                      }
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      minLength={8}
                      required
                    />
                  </div>

                  {error ? (
                    <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-rose-300">
                      {error}
                    </p>
                  ) : null}

                  <DialogFooter>
                    {account.demo && mode === 'signin' ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={useDemo}
                        disabled={busy}
                      >
                        Use demo credentials
                      </Button>
                    ) : null}
                    <Button type="submit" disabled={busy}>
                      {busy
                        ? mode === 'signup'
                          ? 'Creating account…'
                          : 'Signing in…'
                        : mode === 'signup'
                          ? 'Create account'
                          : 'Sign in'}
                    </Button>
                  </DialogFooter>
                </form>
              </>
            ) : (
              <>
                <dl className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[12px]">
                  <dt className="text-muted-foreground">Role</dt>
                  <dd>{account.isAdmin ? 'Admin' : 'Member'}</dd>
                  <dt className="text-muted-foreground">Member since</dt>
                  <dd>{formatDate(account.user.createdAt)}</dd>
                  <dt className="text-muted-foreground">Session expires</dt>
                  <dd>{formatDate(account.session.expiresAt)}</dd>
                </dl>

                {error ? (
                  <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-rose-300">
                    {error}
                  </p>
                ) : null}

                <DialogFooter className="sm:justify-between">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => void signOut(true)}
                    disabled={busy}
                  >
                    Switch account
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void signOut(false)}
                    disabled={busy}
                  >
                    <LogOut className="size-3.5" />
                    {busy ? 'Signing out…' : 'Sign out'}
                  </Button>
                </DialogFooter>
              </>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
