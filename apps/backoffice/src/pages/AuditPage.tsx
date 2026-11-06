import { useState } from 'react'
import { Pagination } from '../components/Pagination'
import { formatDate } from '../lib/format'
import { useAdminData } from '../lib/useAdminData'
import type { AuditEntry, Page } from '../types'

const PAGE_SIZE = 25

type Props = { refreshKey: number }

export function AuditPage({ refreshKey }: Props) {
  const [offset, setOffset] = useState(0)
  const { data, error, loading } = useAdminData<
    Page<{ entries: AuditEntry[] }>
  >(`/api/admin/audit?limit=${PAGE_SIZE}&offset=${offset}`, refreshKey)

  return (
    <div className="stack">
      <section className="card">
        <header className="card-head">
          <div>
            <h2>Admin audit log</h2>
            <p>Exports and other privileged actions land here.</p>
          </div>
          {data ? <span className="badge">{data.total} entries</span> : null}
        </header>

        {error ? <div className="alert">{error}</div> : null}

        {!data && loading ? (
          <div className="empty">Loading audit log…</div>
        ) : data && data.entries.length === 0 ? (
          <div className="empty">
            Nothing yet. Export the user directory to create the first entry.
          </div>
        ) : data ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((entry) => (
                    <tr key={entry.id}>
                      <td title={entry.createdAt}>
                        {formatDate(entry.createdAt)}
                      </td>
                      <td>{entry.actorEmail}</td>
                      <td>
                        <span className="badge">{entry.action}</span>
                      </td>
                      <td>{entry.detail || '—'}</td>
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
