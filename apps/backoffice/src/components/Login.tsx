import { useState, type FormEvent } from 'react'
import { signIn } from '../api'
import type { RuntimeConfig } from '../types'

type Props = {
  config: RuntimeConfig | null
  onSignedIn: () => void
}

export function Login({ config, onSignedIn }: Props) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await signIn(email, password)
      onSignedIn()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  function useDemo() {
    if (!config?.demo) return
    setEmail(config.demo.email)
    setPassword(config.demo.password)
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="brand">
          <span className="brand-mark">R</span>
          <span>
            <strong>Rig</strong>
            <small>Backoffice</small>
          </span>
        </div>

        <div className="auth-copy">
          <h1>Admin sign-in</h1>
          <p>
            Users, sessions and product analytics for the Rig workspace. Only
            members of <code>ADMIN_EMAILS</code> get past this screen.
          </p>
        </div>

        <form onSubmit={submit} className="form">
          <label>
            Email
            <input
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              autoFocus
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>

          {error ? <p className="alert">{error}</p> : null}

          <button type="submit" className="button primary" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>

          {config?.demo ? (
            <button type="button" className="button ghost" onClick={useDemo}>
              Use demo credentials
            </button>
          ) : null}
        </form>
      </div>

      <p className="auth-foot">
        Rig backoffice · internal tool · access is audited
      </p>
    </div>
  )
}
