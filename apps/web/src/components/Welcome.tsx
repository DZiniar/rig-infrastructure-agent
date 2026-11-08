import { useEffect, useState } from 'react'
import { getProjects } from '../api'
import type { Me, Project } from '../types'

type Props = {
  me: Me
  adminUrl: string | null
  agentEnabled: boolean
  onSignOut: () => void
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

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 5) return 'Still up'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

function formatDate(value: string | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(date)
}

function today(): string {
  return new Intl.DateTimeFormat('en', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(new Date())
}

export function Welcome({ me, adminUrl, agentEnabled, onSignOut }: Props) {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  async function loadProjects() {
    setLoading(true)
    setError(null)
    try {
      const data = await getProjects()
      setProjects(data.projects)
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Could not load projects.',
      )
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadProjects()
  }, [])

  const firstName = me.user.name.split(/\s+/)[0] || 'there'

  return (
    <div className="app">
      <header className="app-bar">
        <div className="brand">
          <span className="brand-mark">R</span>
          <span>
            <strong>Rig</strong>
            <small>Workspace</small>
          </span>
        </div>

        <div className="app-bar-user">
          <span className="avatar" aria-hidden="true">
            {initials(me.user.name)}
          </span>
          <span className="app-bar-identity">
            <strong>{me.user.name}</strong>
            <small>{me.user.email}</small>
          </span>
          <button
            type="button"
            className="button ghost small"
            onClick={onSignOut}
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="app-main">
        <section className="hero">
          <div className="hero-copy">
            <span className="eyebrow">{today()}</span>
            <h1>
              {greeting()}, {firstName}
            </h1>
            <p>
              Welcome back to your workspace. Everything your agent works on
              starts here.
            </p>
          </div>
          <div className="hero-actions">
            {me.isAdmin && adminUrl ? (
              <a className="button primary" href={adminUrl}>
                Admin console
              </a>
            ) : null}
            <button
              type="button"
              className="button ghost"
              onClick={() => void loadProjects()}
              disabled={loading}
            >
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </section>

        <section className="stat-grid">
          <article className="stat">
            <span className="stat-label">Projects</span>
            <span className="stat-value">
              {projects === null ? '—' : projects.length}
            </span>
            <span className="stat-hint">Connected to your account</span>
          </article>
          <article className="stat">
            <span className="stat-label">Agent</span>
            <span className={`stat-value ${agentEnabled ? '' : 'muted'}`}>
              {agentEnabled ? 'Online' : 'Mock'}
            </span>
            <span className="stat-hint">
              {agentEnabled
                ? 'Live LangGraph service'
                : 'Deterministic local agent'}
            </span>
          </article>
          <article className="stat">
            <span className="stat-label">Member since</span>
            <span className="stat-value small">
              {formatDate(me.user.createdAt)}
            </span>
            <span className="stat-hint">Same account in desktop and web</span>
          </article>
        </section>

        <section className="panel">
          <header className="panel-head">
            <div>
              <h2>Your projects</h2>
              <p>Repositories and environments the agent can work with.</p>
            </div>
            <span className="badge">
              {projects === null ? 'Loading' : `${projects.length} total`}
            </span>
          </header>

          {error ? <p className="alert">{error}</p> : null}

          {!error && projects !== null && projects.length === 0 ? (
            <div className="empty-state">
              <span className="empty-icon" aria-hidden="true">
                +
              </span>
              <strong>No projects yet</strong>
              <p>
                Create your first project in the Rig desktop app. It will show
                up here as soon as it is linked to your account.
              </p>
            </div>
          ) : null}

          {projects !== null && projects.length > 0 ? (
            <ul className="project-list">
              {projects.map((project) => (
                <li key={project.id} className="project">
                  <div className="project-ident">
                    <span className="project-mark" aria-hidden="true">
                      {initials(project.name)}
                    </span>
                    <div>
                      <strong>{project.name}</strong>
                      <small>{project.description || 'No description'}</small>
                    </div>
                  </div>
                  <div className="badges">
                    {project.environment ? (
                      <span className="badge">{project.environment}</span>
                    ) : null}
                    {project.provider ? (
                      <span className="badge">{project.provider}</span>
                    ) : null}
                    {project.region ? (
                      <span className="badge muted">{project.region}</span>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section className="panel account-panel">
          <div>
            <h2>Account</h2>
            <dl className="facts">
              <div>
                <dt>Name</dt>
                <dd>{me.user.name}</dd>
              </div>
              <div>
                <dt>Email</dt>
                <dd>{me.user.email}</dd>
              </div>
              <div>
                <dt>Role</dt>
                <dd>{me.isAdmin ? 'Admin' : 'Member'}</dd>
              </div>
              <div>
                <dt>Session expires</dt>
                <dd>{formatDate(me.session.expiresAt)}</dd>
              </div>
            </dl>
          </div>
          <div className="account-actions">
            {me.isAdmin && adminUrl ? (
              <a className="button primary" href={adminUrl}>
                Open admin console
              </a>
            ) : null}
            <button type="button" className="button ghost" onClick={onSignOut}>
              Sign out of Rig
            </button>
          </div>
        </section>
      </main>

      <footer className="app-foot">
        <span>Rig workspace</span>
        <span>Signed in as {me.user.email}</span>
      </footer>
    </div>
  )
}
