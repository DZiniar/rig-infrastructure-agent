import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { signIn, signUp } from '../api'
import type { RuntimeConfig } from '../types'
import { Field } from './Field'

type Props = {
  config: RuntimeConfig | null
  /** Form shown first; the landing page opens sign-up directly. */
  initialMode?: Mode
  /** When set, the page gets a link back to the public landing page. */
  onBack?: () => void
  onSignedIn: () => void
}

type Mode = 'signin' | 'signup'

const POINTS = [
  'Projects carry their environment, provider and region into every run.',
  'Status, tool calls and token usage stream back while the agent works.',
  'Admins get a separate console for users, sessions and the audit trail.',
]

function CheckIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  )
}

function Brand({ asButton, onClick }: { asButton?: boolean; onClick?: () => void }) {
  const content: ReactNode = (
    <>
      <span className="brand-mark">R</span>
      <span>
        <strong>Rig</strong>
        <small>Infrastructure agent</small>
      </span>
    </>
  )

  if (asButton && onClick) {
    return (
      <button
        type="button"
        className="brand brand-button"
        onClick={onClick}
        aria-label="Rig, back to the landing page"
      >
        {content}
      </button>
    )
  }

  return <div className="brand">{content}</div>
}

export function Login({ config, initialMode = 'signin', onBack, onSignedIn }: Props) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const firstField = useRef<HTMLInputElement>(null)

  // Focus the first field once, when the screen opens. Re-focusing on every
  // mode switch scrolled the page when the form grew.
  useEffect(() => {
    firstField.current?.focus()
  }, [])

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
    <div className="landing auth-page">
      <header className="land-bar">
        <Brand asButton={Boolean(onBack)} onClick={onBack} />
        {onBack ? (
          <div className="land-bar-actions">
            <button type="button" className="button ghost small" onClick={onBack}>
              Back to site
            </button>
          </div>
        ) : null}
      </header>

      <main className="auth-main" id="main">
        <div className="hero-glow" aria-hidden="true" />
        <div className="auth-grid">
          <section className="auth-intro">
            <span className="pill">
              <i aria-hidden="true" />
              Open source workspace
            </span>
            <h1>
              Your infrastructure, <em>one sign-in</em> away.
            </h1>
            <p>
              Rig is the open source harness where an agent works inside your
              projects: it reads the context, proposes changes and waits for
              your approval. Run it yourself, or use this hosted workspace.
            </p>
            <ul className="auth-points">
              {POINTS.map((point) => (
                <li key={point}>
                  <CheckIcon />
                  {point}
                </li>
              ))}
            </ul>
          </section>

          <section className="auth-card" aria-labelledby="auth-title">
            <div className="auth-copy">
              <span className="eyebrow">
                {mode === 'signup' ? 'Create account' : 'Sign in'}
              </span>
              <h1 id="auth-title">
                {mode === 'signup' ? 'Create your account' : 'Welcome back'}
              </h1>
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
                <Field
                  label="Name"
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  inputRef={firstField}
                  required
                />
              ) : null}
              <Field
                label="Email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                inputRef={mode === 'signin' ? firstField : undefined}
                required
              />
              <Field
                label="Password"
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                minLength={8}
                required
              />

              {error ? (
                <p className="alert" role="alert">
                  {error}
                </p>
              ) : null}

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
          </section>
        </div>
      </main>

      <footer className="land-foot auth-foot">
        <Brand />
        <span>Rig workspace · projects and agent runs</span>
      </footer>
    </div>
  )
}
