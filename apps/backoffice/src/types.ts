/** Wire types for the admin API in `apps/api`. */

export type Me = {
  user: { id: string; name: string; email: string; image?: string | null }
  session: { id: string; expiresAt: string }
  isAdmin: boolean
}

export type RuntimeConfig = {
  demoAccess: boolean
  demo: { email: string; password: string } | null
}

export type AdminUser = {
  id: string
  name: string
  email: string
  emailVerified: boolean
  isAnonymous: boolean
  isAdmin: boolean
  createdAt: string
  lastActiveAt: string | null
  sessionCount: number
  provider: string | null
}

export type Overview = {
  users: {
    total: number
    last24h: number
    last7d: number
    last30d: number
    anonymous: number
  }
  sessions: { active: number; total: number }
  providers: { provider: string; count: number }[]
  signups: { date: string; count: number }[]
  recentUsers: AdminUser[]
  agent: { enabled: boolean; url: string | null }
}

export type AdminSession = {
  id: string
  userId: string
  name: string
  email: string
  ipAddress: string | null
  userAgent: string | null
  createdAt: string
  expiresAt: string
  active: boolean
}

export type AuditEntry = {
  id: string
  actorEmail: string
  action: string
  detail: string
  createdAt: string
}

export type Page<T> = {
  total: number
  limit: number
  offset: number
} & T
