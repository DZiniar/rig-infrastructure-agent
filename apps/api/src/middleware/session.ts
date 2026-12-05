import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import { auth, isAdmin, type Session } from '../auth'

export type AppEnv = {
  Variables: {
    session: Session | null
  }
}

/**
 * Remove this once every install that used the old anonymous plugin has signed
 * in: the plugin is gone, but its users and sessions still exist in old SQLite
 * files. Those rows must not keep working as a guest backdoor.
 */
function isLegacyAnonymous(user: Session['user'] | undefined): boolean {
  if (!user) return false
  const legacy = user as { isAnonymous?: boolean; email?: string }
  return (
    legacy.isAnonymous === true ||
    Boolean(legacy.email?.endsWith('@demo.rig.invalid'))
  )
}

/**
 * Desktop clients send a 15-minute JWT instead of the long-lived session
 * cookie. The token carries both `user` and `session`, so routes see the same
 * shape as a cookie session. A malformed or expired token is rejected here,
 * not silently downgraded to the refresh cookie.
 */
async function sessionFromBearer(header: string): Promise<Session> {
  const token = header.slice('Bearer '.length).trim()
  if (!token) {
    throw new HTTPException(401, { message: 'Missing access token.' })
  }

  let payload: unknown
  try {
    payload = (await auth.api.verifyJWT({ body: { token } })).payload
  } catch {
    throw new HTTPException(401, { message: 'Access token expired.' })
  }

  if (!payload || typeof payload !== 'object') {
    throw new HTTPException(401, { message: 'Invalid access token.' })
  }
  const candidate = payload as {
    user?: Session['user']
    session?: Session['session']
  }
  if (!candidate.user?.id || !candidate.session?.id) {
    throw new HTTPException(401, { message: 'Invalid access token.' })
  }
  if (isLegacyAnonymous(candidate.user)) {
    throw new HTTPException(401, { message: 'Anonymous sessions are disabled.' })
  }
  return candidate as Session
}

/** Resolves the Better Auth session (if any) and puts it on the context. */
export const sessionMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const authorization = c.req.header('authorization')
  let session = authorization?.toLowerCase().startsWith('bearer ')
    ? await sessionFromBearer(authorization)
    : await auth.api.getSession({ headers: c.req.raw.headers })
  if (session && isLegacyAnonymous(session.user)) {
    session = null
  }
  c.set('session', session)
  await next()
})

/** Use after `sessionMiddleware` on routes that require a signed-in user. */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const session = c.get('session')
  if (!session) {
    throw new HTTPException(401, { message: 'Sign in to continue.' })
  }
  await next()
})

/** Use after `sessionMiddleware` on routes that only admins may call. */
export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const session = c.get('session')
  if (!session) {
    throw new HTTPException(401, { message: 'Sign in to continue.' })
  }
  if (!isAdmin(session)) {
    throw new HTTPException(403, { message: 'Admin access required.' })
  }
  await next()
})
