import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import {
  getOverview,
  listAudit,
  listSessions,
  listUsers,
  recordAudit,
  usersToCsv,
} from '../admin-store'
import type { AppEnv } from '../middleware/session'

/** Admin-only analytics. `app.ts` mounts this behind requireAdmin. */
export const adminRoutes = new Hono<AppEnv>()

function pageNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function actor(c: Context<AppEnv>) {
  const session = c.get('session')
  if (!session) throw new HTTPException(401, { message: 'Not signed in.' })
  return session
}

adminRoutes.get('/overview', (c) => c.json(getOverview()))

adminRoutes.get('/users', (c) =>
  c.json(
    listUsers({
      query: c.req.query('query'),
      limit: pageNumber(c.req.query('limit'), 25),
      offset: pageNumber(c.req.query('offset'), 0),
    }),
  ),
)

adminRoutes.get('/users/export', (c) => {
  const session = actor(c)
  recordAudit({
    actorId: session.user.id,
    actorEmail: session.user.email,
    action: 'users.export',
    detail: 'Exported the user directory as CSV.',
  })
  c.header('Content-Type', 'text/csv; charset=utf-8')
  c.header('Content-Disposition', 'attachment; filename="rig-users.csv"')
  return c.body(usersToCsv())
})

adminRoutes.get('/sessions', (c) =>
  c.json(
    listSessions({
      limit: pageNumber(c.req.query('limit'), 25),
      offset: pageNumber(c.req.query('offset'), 0),
    }),
  ),
)

adminRoutes.get('/audit', (c) =>
  c.json(
    listAudit({
      limit: pageNumber(c.req.query('limit'), 25),
      offset: pageNumber(c.req.query('offset'), 0),
    }),
  ),
)
