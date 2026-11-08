/** Wire types shared with the user-facing API in `apps/api`. */

export type Me = {
  user: {
    id: string
    name: string
    email: string
    image?: string | null
    createdAt?: string
  }
  session: { id: string; expiresAt: string }
  isAdmin: boolean
}

export type RuntimeConfig = {
  demoAccess: boolean
  demo: { email: string; password: string } | null
  /** Absolute link to the separate admin console, when one is configured. */
  adminUrl: string | null
  /** Empty when the Python agent sidecar is not wired up. */
  agentServiceUrl: string | null
}

export type Project = {
  id: string
  name: string
  description?: string | null
  environment?: string | null
  provider?: string | null
  region?: string | null
  lastActivity?: string | null
}
