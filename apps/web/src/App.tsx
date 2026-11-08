import { useEffect, useState } from 'react'
import { getConfig, getMe, signOut } from './api'
import { Login } from './components/Login'
import { Welcome } from './components/Welcome'
import type { Me, RuntimeConfig } from './types'

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [config, setConfig] = useState<RuntimeConfig | null>(null)

  async function loadSession() {
    try {
      setMe(await getMe())
    } catch {
      setMe(null)
    }
  }

  useEffect(() => {
    getConfig()
      .then(setConfig)
      .catch(() => setConfig(null))
    void loadSession()
  }, [])

  if (me === undefined) {
    return (
      <div className="auth">
        <div className="auth-card">
          <div className="brand">
            <span className="brand-mark">R</span>
            <span>
              <strong>Rig</strong>
              <small>Workspace</small>
            </span>
          </div>
          <p className="muted-copy">Checking the session…</p>
        </div>
      </div>
    )
  }

  if (!me) {
    return <Login config={config} onSignedIn={() => void loadSession()} />
  }

  return (
    <Welcome
      me={me}
      adminUrl={config?.adminUrl ?? null}
      agentEnabled={Boolean(config?.agentServiceUrl)}
      onSignOut={() => {
        void signOut().finally(() => setMe(null))
      }}
    />
  )
}
