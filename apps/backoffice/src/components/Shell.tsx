import type { ReactNode } from 'react'
import type { Me } from '../types'

export type Section = 'overview' | 'users' | 'sessions' | 'audit'

const SECTIONS: { id: Section; label: string; hint: string }[] = [
  { id: 'overview', label: 'Overview', hint: 'Product health at a glance' },
  { id: 'users', label: 'Users', hint: 'Directory and growth' },
  { id: 'sessions', label: 'Sessions', hint: 'Who is signed in' },
  { id: 'audit', label: 'Audit log', hint: 'Admin actions' },
]

type Props = {
  me: Me
  section: Section
  onSection: (section: Section) => void
  onRefresh: () => void
  onSignOut: () => void
  children: ReactNode
}

export function Shell({
  me,
  section,
  onSection,
  onRefresh,
  onSignOut,
  children,
}: Props) {
  const active = SECTIONS.find((item) => item.id === section) ?? SECTIONS[0]

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">R</span>
          <span>
            <strong>Rig</strong>
            <small>Backoffice</small>
          </span>
        </div>

        <nav className="nav">
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${item.id === section ? 'active' : ''}`}
              onClick={() => onSection(item.id)}
            >
              <span>{item.label}</span>
              <small>{item.hint}</small>
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <span className="eyebrow">Signed in as</span>
          <strong>{me.user.email}</strong>
          <button type="button" className="button ghost small" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div>
            <span className="eyebrow">Admin</span>
            <h1>{active?.label}</h1>
            <p>{active?.hint}</p>
          </div>
          <button type="button" className="button ghost small" onClick={onRefresh}>
            Refresh data
          </button>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  )
}
