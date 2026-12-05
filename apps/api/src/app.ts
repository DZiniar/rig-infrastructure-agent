import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { auth, isAdmin } from './auth'
import { config, socialProviders } from './config'
import {
  requireAdmin,
  requireSession,
  sessionMiddleware,
  type AppEnv,
} from './middleware/session'
import { adminRoutes } from './routes/admin'
import { agentRoutes } from './routes/agent'
import { projectRoutes } from './routes/projects'

export const app = new Hono<AppEnv>()

app.use(
  '/api/*',
  cors({
    origin: config.appOrigins,
    credentials: true,
  }),
)

app.get('/api/health', (c) =>
  c.json({
    ok: true,
    service: 'rig-api',
    agentServiceEnabled: config.agentServiceUrl !== null,
  }),
)

/** Public runtime config, so clients show only the sign-in options that work. */
app.get('/api/config', (c) =>
  c.json({
    socialProviders: (Object.keys(socialProviders) as Array<
      keyof typeof socialProviders
    >).filter((provider) => socialProviders[provider]),
    demoAccess: config.demoAccess,
    // Public by design: the desktop sign-in form can fill in the demo account.
    demo: config.demoAccess
      ? { email: config.demo.email, password: config.demo.password }
      : null,
    agentEnabled: config.agentServiceUrl !== null,
    adminUrl: config.adminUrl,
  }),
)

// Better Auth owns the whole /api/auth/* subtree (sign-in, callbacks, session).
app.all('/api/auth/*', (c) => auth.handler(c.req.raw))

app.get('/api/me', sessionMiddleware, (c) => {
  const session = c.get('session')
  if (!session) {
    throw new HTTPException(401, { message: 'Not signed in.' })
  }
  return c.json({ ...session, isAdmin: isAdmin(session) })
})

// Project control plane: projects, threads, messages and agent runs. Every
// route is scoped to the signed-in user inside `projectRoutes`.
for (const path of [
  '/api/agent/*',
  '/api/projects',
  '/api/projects/*',
  '/api/threads/*',
  '/api/runs/*',
]) {
  app.use(path, sessionMiddleware, requireSession)
}
app.route('/api', projectRoutes)
app.route('/api', agentRoutes)

app.use('/api/admin/*', sessionMiddleware, requireAdmin)
app.route('/api/admin', adminRoutes)

// The backoffice is a separate Vite app (`apps/backoffice`). In production the
// API serves its build from the same origin, so session cookies just work;
// in development Vite proxies `/api` here.
const backofficeDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../backoffice/dist',
)

app.get('/admin', (c) => c.redirect('/admin/'))

app.use(
  '/admin/*',
  serveStatic({
    root: backofficeDir,
    rewriteRequestPath: (path) => path.replace(/^\/admin/, '') || '/',
  }),
)

// A missing build should explain itself instead of returning a bare 404.
app.get('/admin/*', (c) => {
  try {
    return c.html(readFileSync(resolve(backofficeDir, 'index.html'), 'utf8'))
  } catch {
    return c.text(
      'The backoffice build is missing. Run `pnpm build:backoffice`.',
      503,
    )
  }
})

app.notFound((c) => c.json({ error: 'Not found' }, 404))

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return c.json({ error: error.message }, error.status)
  }
  console.error(error)
  return c.json({ error: 'Internal server error' }, 500)
})

export type AppType = typeof app
