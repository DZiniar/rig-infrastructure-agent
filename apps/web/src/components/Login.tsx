import { useState, type FormEvent } from 'react'
import { signIn, signUp } from '../api'
import type { RuntimeConfig } from '../types'

type Props = {
  config: RuntimeConfig | null
  /** Form shown first; the landing page opens sign-up directly. */
  initialMode?: Mode
  /** When set, the card gets a link back to the public landing page. */
  onBack?: () => void
  onSignedIn: () => void
}

type Mode = 'signin' | 'signup'

export function Login({ config, initialMode = 'signin', onBack, onSignedIn }: Props) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (mode === 'signup') {
        await signUp(name.trim(), email, password)
      } else {
        await signIn(email, password)
      }
      onSignedIn()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  function switchMode(next: Mode) {
    setMode(next)
    setError(null)
  }

  function useDemo() {
    if (!config?.demo) return
    setMode('signin')
    setEmail(config.demo.email)
    setPassword(config.demo.password)
  }

  return (
    <div className="auth">
      <div className="auth-card">
        {onBack ? (
          <button type="button" className="link-button auth-back" onClick={onBack}>
            ← Back to site
          </button>
        ) : null}

        <div className="brand">
          <span className="brand-mark">R</span>
          <span>
            <strong>Rig</strong>
            <small>Workspace</small>
          </span>
        </div>

        <div className="auth-copy">
          <h1>{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h1>
          <p>
            {mode === 'signup'
              ? 'One account for projects, runs and everything your agent does.'
              : 'Sign in to pick up your projects and agent runs where you left off.'}
          </p>
        </div>

        <div className="tabs" role="tablist" aria-label="Authentication mode">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signin'}
            className={`tab ${mode === 'signin' ? 'active' : ''}`}
            onClick={() => switchMode('signin')}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            className={`tab ${mode === 'signup' ? 'active' : ''}`}
            onClick={() => switchMode('signup')}
          >
            Create account
          </button>
        </div>

        <form onSubmit={submit} className="form">
          {mode === 'signup' ? (
            <label>
              Name
              <input
                type="text"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                autoFocus
              />
            </label>
          ) : null}
          <label>
            Email
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              autoFocus={mode === 'signin'}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              minLength={8}
              required
            />
          </label>

          {error ? <p className="alert">{error}</p> : null}

          <button type="submit" className="button primary" disabled={busy}>
            {busy
              ? mode === 'signup'
                ? 'Creating account…'
                : 'Signing in…'
              : mode === 'signup'
                ? 'Create account'
                : 'Sign in'}
          </button>

          {config?.demo && mode === 'signin' ? (
            <button type="button" className="button ghost" onClick={useDemo}>
              Use demo credentials
            </button>
          ) : null}
        </form>

        <p className="auth-switch">
          {mode === 'signin' ? 'New to Rig?' : 'Already have an account?'}{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => switchMode(mode === 'signin' ? 'signup' : 'signin')}
          >
            {mode === 'signin' ? 'Create an account' : 'Sign in'}
          </button>
        </p>
      </div>

      {onBack ? (
        <p className="auth-switch">
          Just looking?{' '}
          <button type="button" className="link-button" onClick={onBack}>
            Back to the site
          </button>
        </p>
      ) : (
        <p className="auth-foot">Rig workspace · your projects and agent runs</p>
      )}
    </div>
  )
}
