import { useState, type FormEvent } from 'react'
import { Activity } from 'lucide-react'
import type { Account, AuthConfig } from '@rig/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

type LoginScreenProps = {
  config: AuthConfig | null
  onSignedIn: (account: Account) => Promise<void> | void
}

type Mode = 'signin' | 'signup'

export function LoginScreen({ config, onSignedIn }: LoginScreenProps) {
  const [mode, setMode] = useState<Mode>('signin')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function switchMode(next: Mode) {
    setMode(next)
    setError(null)
  }

  function useDemo() {
    if (!config?.demo) return
    setMode('signin')
    setEmail(config.demo.email)
    setPassword(config.demo.password)
    setError(null)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const account =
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
      await onSignedIn(account)
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not sign in.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="relative flex h-screen w-screen items-center justify-center overflow-hidden bg-background p-6">
      <div className="app-drag absolute inset-x-0 top-0 h-10" />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-1/3 left-1/2 size-[640px] -translate-x-1/2 rounded-full bg-emerald-400/[0.07] blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -bottom-32 size-[420px] rounded-full bg-emerald-400/[0.04] blur-3xl"
      />

      <div className="app-no-drag relative flex w-full max-w-[400px] flex-col gap-5 rounded-xl border border-border/80 bg-card p-7 shadow-2xl shadow-black/50">
        <div className="flex items-center gap-2.5">
          <div className="grid size-8 place-items-center rounded-md bg-gradient-to-br from-emerald-300 to-emerald-600 text-emerald-950 shadow-[0_0_18px_rgba(52,211,153,0.25)]">
            <Activity className="size-4" strokeWidth={2.6} />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-[16px] font-semibold tracking-tight">
              Rig
            </span>
            <span className="font-mono text-[10px] tracking-[0.12em] text-muted-foreground/70 uppercase">
              Workspace
            </span>
          </div>
        </div>

        <div>
          <h1 className="text-[22px] font-semibold tracking-tight">
            {mode === 'signup' ? 'Create your account' : 'Sign in to Rig'}
          </h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted-foreground">
            {mode === 'signup'
              ? 'One account for projects, chats and every agent run.'
              : 'Projects, chats and run history stay with your account.'}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Authentication mode"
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
              onClick={() => switchMode(value)}
              className={cn(
                'rounded px-2 py-1.5 text-[12px] transition-colors',
                mode === value
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <form onSubmit={submit} className="space-y-3">
          {mode === 'signup' ? (
            <div className="space-y-1.5">
              <label
                htmlFor="login-name"
                className="text-[12px] font-medium text-foreground/90"
              >
                Name
              </label>
              <Input
                id="login-name"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Ada Lovelace"
                minLength={2}
                required
                autoFocus
              />
            </div>
          ) : null}

          <div className="space-y-1.5">
            <label
              htmlFor="login-email"
              className="text-[12px] font-medium text-foreground/90"
            >
              Email
            </label>
            <Input
              id="login-email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              required
              autoFocus={mode === 'signin'}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="login-password"
              className="text-[12px] font-medium text-foreground/90"
            >
              Password
            </label>
            <Input
              id="login-password"
              type="password"
              autoComplete={
                mode === 'signup' ? 'new-password' : 'current-password'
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

          <Button type="submit" className="w-full" disabled={busy}>
            {busy
              ? mode === 'signup'
                ? 'Creating account…'
                : 'Signing in…'
              : mode === 'signup'
                ? 'Create account'
                : 'Sign in'}
          </Button>

          {config?.demo && mode === 'signin' ? (
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={useDemo}
              disabled={busy}
            >
              Use demo credentials
            </Button>
          ) : null}
        </form>

        <p className="text-center text-[11px] text-muted-foreground/70">
          Rig has no guest mode. An account is required.
        </p>
      </div>
    </div>
  )
}
