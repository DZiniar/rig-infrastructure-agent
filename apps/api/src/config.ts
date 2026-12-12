import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { config as loadEnvFile } from 'dotenv'

/**
 * The API runs from `apps/api`, while `.env` lives at the repository root.
 * Walk up until a `.env` is found; a service-local file overrides it. Real
 * environment variables always win, so Docker and production are unchanged.
 */
function loadEnv(): void {
  // A service-local file wins over the repository one; real environment
  // variables win over both because dotenv never overrides by default.
  const local = resolve(process.cwd(), '.env')
  if (existsSync(local)) loadEnvFile({ path: local })

  let directory = resolve(process.cwd())
  for (let depth = 0; depth < 8; depth += 1) {
    const file = join(directory, '.env')
    if (existsSync(file) && file !== local) {
      loadEnvFile({ path: file })
      return
    }
    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

loadEnv()

const port = Number(process.env.PORT ?? 8787)
const appOrigins = (
  process.env.APP_ORIGINS ??
  'http://localhost:5173,http://localhost:5174,http://localhost:5175'
)
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

const demoAccess =
  process.env.DEMO_ACCESS != null
    ? process.env.DEMO_ACCESS.toLowerCase() === 'true'
    : // The shared demo account is convenient locally and dangerous anywhere
      // else: it hands every visitor the same identity.
      process.env.NODE_ENV !== 'production'
const demoEmail = process.env.DEMO_EMAIL ?? 'demo@rig.dev'

export const config = {
  port,
  appOrigins,
  baseURL: process.env.BETTER_AUTH_URL ?? `http://localhost:${port}`,
  secret:
    process.env.BETTER_AUTH_SECRET?.trim() ||
    (process.env.NODE_ENV === 'production'
      ? undefined
      : 'rig-dev-secret-do-not-use-in-production'),
  databasePath: process.env.AUTH_DB_PATH ?? './data/auth.db',
  /** Python LangGraph sidecar. Empty disables live runs and keeps the mock. */
  agentServiceUrl:
    process.env.AGENT_SERVICE_URL?.trim().replace(/\/$/, '') || null,
  /**
   * Absolute link to the admin console when it runs as a separate service.
   * Empty means "same origin", i.e. the API-served `/admin` build.
   */
  adminUrl: process.env.ADMIN_URL?.trim().replace(/\/$/, '') || null,
  /** Shared secret sent as `x-agent-token` to the Python service. */
  agentServiceToken: process.env.AGENT_SERVICE_TOKEN?.trim() || null,
  demoAccess,
  demo: {
    email: demoEmail,
    password: process.env.DEMO_PASSWORD ?? 'rig-demo-2026',
    name: 'Rig explorer',
  },
  adminEmails: (process.env.ADMIN_EMAILS ?? (demoAccess ? demoEmail : ''))
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean),
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  },
  github: {
    clientId: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
  },
} as const

if (process.env.NODE_ENV === 'production' && !config.secret) {
  throw new Error('BETTER_AUTH_SECRET is required in production')
}

export const socialProviders = {
  google: Boolean(config.google.clientId && config.google.clientSecret),
  github: Boolean(config.github.clientId && config.github.clientSecret),
}
