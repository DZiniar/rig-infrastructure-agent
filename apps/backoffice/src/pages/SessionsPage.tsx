import { useState } from 'react'
import { Pagination } from '../components/Pagination'
import { formatDate, relative, shortAgent } from '../lib/format'
import { useAdminData } from '../lib/useAdminData'
import type { AdminSession, Page } from '../types'

const PAGE_SIZE = 25

type Props = { refreshKey: number }

export function SessionsPage({ refreshKey }: Props) {
  const [offset, setOffset] = useState(0)
  const { data, error, loading } = useAdminData<
    Page<{ sessions: AdminSession[] }>
  >(`/api/admin/sessions?limit=${PAGE_SIZE}&offset=${offset}`, refreshKey)

  return (
    <div className="stack">
      <section className="card">
        <header className="card-head">
          <div>
            <h2>Session log</h2>
            <p>
              Active and expired sessions. Better Auth refreshes the expiry on
              activity.
            </p>
          </div>
          {data ? (
            <span className="badge">{data.total} total</span>
          ) : null}
        </header>

        {error ? <div className="alert">{error}</div> : null}

        {!data && loading ? (
          <div className="empty">Loading sessions…</div>
        ) : data && data.sessions.length === 0 ? (
          <div className="empty">No sessions recorded yet.</div>
        ) : data ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>State</th>
                    <th>Client</th>
                    <th>IP</th>
                    <th>Started</th>
                    <th>Expires</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sessions.map((session) => (
                    <tr key={session.id}>
                      <td>
                        <div className="identity">
                          <span>
                            <strong>{session.name}</strong>
                            <small>{session.email}</small>
                          </span>
                        </div>
                      </td>
                      <td>
                        <span
                          className={`badge ${session.active ? 'ok' : 'muted'}`}
                        >
                          {session.active ? 'active' : 'expired'}
                        </span>
                      </td>
                      <td>{shortAgent(session.userAgent)}</td>
                      <td className="mono">{session.ipAddress ?? '—'}</td>
                      <td title={session.createdAt}>
                        {formatDate(session.createdAt)}
                      </td>
                      <td title={session.expiresAt}>
                        {relative(session.expiresAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              total={data.total}
              limit={data.limit}
              offset={data.offset}
              onChange={setOffset}
            />
          </>
        ) : null}
      </section>
    </div>
  )
}
