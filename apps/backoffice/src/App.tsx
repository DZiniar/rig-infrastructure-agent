import { useEffect, useState } from 'react'
import { getConfig, getMe, signOut } from './api'
import { Login } from './components/Login'
import { Shell, type Section } from './components/Shell'
import { AuditPage } from './pages/AuditPage'
import { OverviewPage } from './pages/OverviewPage'
import { SessionsPage } from './pages/SessionsPage'
import { UsersPage } from './pages/UsersPage'
import type { Me, RuntimeConfig } from './types'

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [config, setConfig] = useState<RuntimeConfig | null>(null)
  const [section, setSection] = useState<Section>('overview')
  const [refreshKey, setRefreshKey] = useState(0)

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
              <small>Backoffice</small>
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

  if (!me.isAdmin) {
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
          <h1>Admin access required</h1>
          <p className="muted-copy">
            You are signed in as <strong>{me.user.email}</strong>, but this
            account is not in <code>ADMIN_EMAILS</code>.
          </p>
          <button
            type="button"
            className="button ghost"
            onClick={() => {
              void signOut().finally(() => setMe(null))
            }}
          >
            Sign out
          </button>
        </div>
      </div>
    )
  }

  return (
    <Shell
      me={me}
      section={section}
      onSection={setSection}
      onRefresh={() => setRefreshKey((key) => key + 1)}
      onSignOut={() => {
        void signOut().finally(() => setMe(null))
      }}
    >
      {section === 'overview' ? <OverviewPage refreshKey={refreshKey} /> : null}
      {section === 'users' ? <UsersPage refreshKey={refreshKey} /> : null}
      {section === 'sessions' ? <SessionsPage refreshKey={refreshKey} /> : null}
      {section === 'audit' ? <AuditPage refreshKey={refreshKey} /> : null}
    </Shell>
  )
}
