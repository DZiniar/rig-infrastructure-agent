import { useCallback, useEffect, useState } from 'react'
import { getConfig, getMe, signOut } from './api'
import { Landing } from './components/Landing'
import { Login } from './components/Login'
import { Welcome } from './components/Welcome'
import type { Me, RuntimeConfig } from './types'

type View = 'landing' | 'auth'

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [config, setConfig] = useState<RuntimeConfig | null>(null)
  const [view, setView] = useState<View>('landing')
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin')

  const loadSession = useCallback(async () => {
    try {
      setMe(await getMe())
    } catch {
      setMe(null)
    }
  }, [])

  useEffect(() => {
    getConfig()
      .then(setConfig)
      .catch(() => setConfig(null))
    void loadSession()
  }, [loadSession])

  function openAuth(mode: 'signin' | 'signup') {
    setAuthMode(mode)
    setView('auth')
    window.scrollTo({ top: 0 })
  }

  if (me === undefined) {
    return (
      <div className="landing auth-page">
        <main className="auth-main">
          <div className="hero-glow" aria-hidden="true" />
          <div className="auth-card auth-card-solo">
            <div className="brand">
              <span className="brand-mark">R</span>
              <span>
                <strong>Rig</strong>
                <small>Infrastructure agent</small>
              </span>
            </div>
            <p className="muted-copy">Checking the session…</p>
          </div>
        </main>
      </div>
    )
  }

  if (!me) {
    // Signed-out visitors get the public landing page; the sign-in form is
    // one click away from any call to action on it.
    if (view === 'landing') {
      return (
        <Landing
          onGetStarted={() => openAuth('signup')}
          onSignIn={() => openAuth('signin')}
        />
      )
    }
    return (
      <Login
        config={config}
        initialMode={authMode}
        onBack={() => setView('landing')}
        onSignedIn={() => void loadSession()}
      />
    )
  }

  return (
    <Welcome
      me={me}
      adminUrl={config?.adminUrl ?? null}
      agentEnabled={Boolean(config?.agentServiceUrl)}
      onSignOut={() => {
        void signOut().finally(() => {
          setView('landing')
          setMe(null)
        })
      }}
    />
  )
}
