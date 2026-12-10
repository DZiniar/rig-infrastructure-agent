import { formatDate, formatDay, initials } from '../lib/format'
import { useAdminData } from '../lib/useAdminData'
import type { AdminUser, Overview } from '../types'

type Props = { refreshKey: number }

export function OverviewPage({ refreshKey }: Props) {
  const { data, error, loading } = useAdminData<Overview>(
    '/api/admin/overview',
    refreshKey,
  )

  if (error) return <div className="alert">{error}</div>
  if (!data || loading) return <div className="skeleton-grid" />

  const maxSignups = Math.max(...data.signups.map((day) => day.count), 1)
  const maxProvider = Math.max(...data.providers.map((item) => item.count), 1)
  const providerTotal = Math.max(
    data.providers.reduce((sum, item) => sum + item.count, 0),
    1,
  )

  return (
    <div className="stack">
      <div className="stat-grid">
        <Stat
          label="Users"
          value={data.users.total}
          hint={`${data.users.last30d} in the last 30 days`}
        />
        <Stat
          label="New in 24h"
          value={data.users.last24h}
          hint={`${data.users.last7d} in the last 7 days`}
          tone="accent"
        />
        <Stat
          label="Active sessions"
          value={data.sessions.active}
          hint={`${data.sessions.total} total sessions`}
        />
      </div>

      <section className="card">
        <header className="card-head">
          <div>
            <h2>Signups · last 14 days</h2>
            <p>New user records per day, UTC.</p>
          </div>
          <span className="badge">{data.users.last7d} this week</span>
        </header>
        <div
          className="bar-chart"
          role="img"
          aria-label="Daily signups for the last 14 days"
        >
          {data.signups.map((day) => (
            <div className="bar-column" key={day.date}>
              <span className="bar-value">{day.count || ''}</span>
              <div
                className="bar"
                style={{
                  height: `${Math.max((day.count / maxSignups) * 100, 2)}%`,
                }}
                title={`${day.date}: ${day.count} signups`}
              />
              <span className="bar-label">{formatDay(day.date)}</span>
            </div>
          ))}
        </div>
      </section>

      <div className="split">
        <section className="card">
          <header className="card-head">
            <div>
              <h2>Sign-in providers</h2>
              <p>Linked accounts by Better Auth provider.</p>
            </div>
          </header>
          {data.providers.length === 0 ? (
            <Empty text="No accounts yet." />
          ) : (
            <ul className="meter-list">
              {data.providers.map((item) => (
                <li key={item.provider}>
                  <div className="meter-label">
                    <strong>{item.provider}</strong>
                    <span>{item.count}</span>
                  </div>
                  <div className="meter">
                    <span
                      style={{
                        width: `${Math.max((item.count / maxProvider) * 100, 4)}%`,
                      }}
                    />
                  </div>
                  <small>
                    {Math.round((item.count / providerTotal) * 100)}% of
                    accounts
                  </small>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card">
          <header className="card-head">
            <div>
              <h2>Agent runtime</h2>
              <p>Python sidecar the desktop will stream from.</p>
            </div>
            <span className={`badge ${data.agent.enabled ? 'ok' : 'muted'}`}>
              {data.agent.enabled ? 'Configured' : 'Mock only'}
            </span>
          </header>
          <dl className="facts">
            <div>
              <dt>Service URL</dt>
              <dd>{data.agent.url ?? 'not set'}</dd>
            </div>
            <div>
              <dt>Desktop runtime</dt>
              <dd>
                {data.agent.enabled
                  ? 'live through the API proxy, mock fallback'
                  : 'mock only (agent service not configured)'}
              </dd>
            </div>
            <div>
              <dt>Approvals</dt>
              <dd>not implemented</dd>
            </div>
          </dl>
        </section>
      </div>

      <section className="card">
        <header className="card-head">
          <div>
            <h2>Recent users</h2>
            <p>The five newest accounts.</p>
          </div>
        </header>
        <RecentUsers users={data.recentUsers} />
      </section>
    </div>
  )
}

function Stat(props: {
  label: string
  value: number
  hint: string
  tone?: 'default' | 'accent'
}) {
  return (
    <article className={`stat ${props.tone ?? 'default'}`}>
      <span className="stat-label">{props.label}</span>
      <strong className="stat-value">{props.value}</strong>
      <span className="stat-hint">{props.hint}</span>
    </article>
  )
}

function RecentUsers({ users }: { users: AdminUser[] }) {
  if (users.length === 0) return <Empty text="No users yet." />
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>User</th>
            <th>Provider</th>
            <th>Created</th>
            <th>Sessions</th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id}>
              <td>
                <div className="identity">
                  <span className="avatar">{initials(user.name)}</span>
                  <span>
                    <strong>{user.name}</strong>
                    <small>{user.email}</small>
                  </span>
                </div>
              </td>
              <td>{user.provider ?? '—'}</td>
              <td title={user.createdAt}>{formatDate(user.createdAt)}</td>
              <td>{user.sessionCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>
}
