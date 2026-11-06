import { useEffect, useState } from 'react'
import { Pagination } from '../components/Pagination'
import { formatDate, initials, relative } from '../lib/format'
import { useAdminData } from '../lib/useAdminData'
import type { AdminUser, Page } from '../types'

const PAGE_SIZE = 25

type Props = { refreshKey: number }

export function UsersPage({ refreshKey }: Props) {
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim())
      setOffset(0)
    }, 250)
    return () => clearTimeout(timer)
  }, [search])

  const path = `/api/admin/users?limit=${PAGE_SIZE}&offset=${offset}${
    query ? `&query=${encodeURIComponent(query)}` : ''
  }`
  const { data, error, loading } = useAdminData<
    Page<{ users: AdminUser[] }>
  >(path, refreshKey)

  return (
    <div className="stack">
      <section className="card">
        <header className="card-head">
          <div>
            <h2>User directory</h2>
            <p>Every account known to the API, newest first.</p>
          </div>
          <div className="toolbar">
            <input
              className="search"
              type="search"
              placeholder="Search email or name"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <a className="button ghost small" href="/api/admin/users/export" download>
              Export CSV
            </a>
          </div>
        </header>

        {error ? <div className="alert">{error}</div> : null}

        {!data && loading ? (
          <div className="empty">Loading users…</div>
        ) : data && data.users.length === 0 ? (
          <div className="empty">No users match this search.</div>
        ) : data ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Provider</th>
                    <th>Flags</th>
                    <th>Created</th>
                    <th>Last active</th>
                    <th>Sessions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.users.map((user) => (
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
                      <td>
                        <div className="badges">
                          {user.isAdmin ? <span className="badge ok">admin</span> : null}
                          {user.isAnonymous ? (
                            <span className="badge muted">anonymous</span>
                          ) : null}
                          {user.emailVerified ? (
                            <span className="badge">verified</span>
                          ) : null}
                        </div>
                      </td>
                      <td title={user.createdAt}>{formatDate(user.createdAt)}</td>
                      <td title={user.lastActiveAt ?? undefined}>
                        {relative(user.lastActiveAt)}
                      </td>
                      <td>{user.sessionCount}</td>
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
