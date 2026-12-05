import { randomUUID } from 'node:crypto'
import { db } from './db'
import { config } from './config'

/** Read-only analytics for the admin backoffice, plus its audit trail. */

export type AdminUser = {
  id: string
  name: string
  email: string
  emailVerified: boolean
  isAdmin: boolean
  createdAt: string
  lastActiveAt: string | null
  sessionCount: number
  provider: string | null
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

export type AdminAuditEntry = {
  id: string
  actorEmail: string
  action: string
  detail: string
  createdAt: string
}

type UserRow = Omit<AdminUser, 'emailVerified' | 'isAdmin'> & {
  emailVerified: number
}

type SessionRow = Omit<AdminSession, 'active'> & { active: number }

function isoDaysAgo(days: number): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString()
}

function toUser(row: UserRow): AdminUser {
  return {
    ...row,
    emailVerified: row.emailVerified === 1,
    isAdmin: config.adminEmails.includes(row.email.toLowerCase()),
    sessionCount: Number(row.sessionCount),
  }
}

export function initAdminSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_audit (
      id TEXT PRIMARY KEY,
      actorId TEXT NOT NULL,
      actorEmail TEXT NOT NULL,
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS admin_audit_createdAt_idx
      ON admin_audit (createdAt);
  `)
}

export function getOverview() {
  const now = new Date().toISOString()
  const day = isoDaysAgo(1)
  const week = isoDaysAgo(7)
  const month = isoDaysAgo(30)
  const fortnight = isoDaysAgo(14)

  const count = (sql: string, ...params: unknown[]) =>
    Number((db.prepare(sql).get(...params) as { c: number }).c)

  const signupRows = db
    .prepare(
      `SELECT substr(createdAt, 1, 10) AS date, count(*) AS c
       FROM user WHERE createdAt >= ? GROUP BY date ORDER BY date`,
    )
    .all(fortnight) as { date: string; c: number }[]

  // Fill the quiet days so the chart keeps a stable width.
  const byDay = new Map(signupRows.map((row) => [row.date, Number(row.c)]))
  const signups: { date: string; count: number }[] = []
  for (let offset = 13; offset >= 0; offset -= 1) {
    const date = isoDaysAgo(offset).slice(0, 10)
    signups.push({ date, count: byDay.get(date) ?? 0 })
  }

  const providers = db
    .prepare(
      `SELECT providerId AS provider, count(*) AS c
       FROM account GROUP BY providerId ORDER BY c DESC`,
    )
    .all() as { provider: string; c: number }[]

  return {
    users: {
      total: count('SELECT count(*) AS c FROM user'),
      last24h: count('SELECT count(*) AS c FROM user WHERE createdAt >= ?', day),
      last7d: count('SELECT count(*) AS c FROM user WHERE createdAt >= ?', week),
      last30d: count(
        'SELECT count(*) AS c FROM user WHERE createdAt >= ?',
        month,
      ),
    },
    sessions: {
      active: count('SELECT count(*) AS c FROM session WHERE expiresAt > ?', now),
      total: count('SELECT count(*) AS c FROM session'),
    },
    providers: providers.map((row) => ({
      provider: row.provider,
      count: Number(row.c),
    })),
    signups,
    recentUsers: listUsers({ limit: 5 }).users,
    agent: {
      enabled: config.agentServiceUrl !== null,
      url: config.agentServiceUrl,
    },
  }
}

export function listUsers(input: {
  query?: string
  limit?: number
  offset?: number
}) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100)
  const offset = Math.max(input.offset ?? 0, 0)
  const query = input.query?.trim() ?? ''
  const filter = query ? 'WHERE u.email LIKE ? OR u.name LIKE ?' : ''
  const params = query ? [`%${query}%`, `%${query}%`] : []

  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.emailVerified, u.createdAt,
        (SELECT count(*) FROM session s WHERE s.userId = u.id) AS sessionCount,
        (SELECT max(s.updatedAt) FROM session s WHERE s.userId = u.id)
          AS lastActiveAt,
        (SELECT a.providerId FROM account a WHERE a.userId = u.id
          ORDER BY a.createdAt LIMIT 1) AS provider
       FROM user u ${filter}
       ORDER BY u.createdAt DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as UserRow[]

  const total = Number(
    (
      db
        .prepare(`SELECT count(*) AS c FROM user u ${filter}`)
        .get(...params) as { c: number }
    ).c,
  )

  return { users: rows.map(toUser), total, limit, offset }
}

export function listSessions(input: { limit?: number; offset?: number }) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100)
  const offset = Math.max(input.offset ?? 0, 0)
  const now = new Date().toISOString()

  const rows = db
    .prepare(
      `SELECT s.id, s.userId, u.name, u.email, s.ipAddress, s.userAgent,
        s.createdAt, s.expiresAt, (s.expiresAt > ?) AS active
       FROM session s JOIN user u ON u.id = s.userId
       ORDER BY s.createdAt DESC LIMIT ? OFFSET ?`,
    )
    .all(now, limit, offset) as SessionRow[]

  const total = Number(
    (db.prepare('SELECT count(*) AS c FROM session').get() as { c: number }).c,
  )

  return {
    sessions: rows.map((row) => ({ ...row, active: row.active === 1 })),
    total,
    limit,
    offset,
  }
}

export function listAudit(input: { limit?: number; offset?: number }) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100)
  const offset = Math.max(input.offset ?? 0, 0)

  const entries = db
    .prepare(
      `SELECT id, actorEmail, action, detail, createdAt
       FROM admin_audit ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as AdminAuditEntry[]

  const total = Number(
    (
      db.prepare('SELECT count(*) AS c FROM admin_audit').get() as {
        c: number
      }
    ).c,
  )

  return { entries, total, limit, offset }
}

export function recordAudit(input: {
  actorId: string
  actorEmail: string
  action: string
  detail?: string
}): void {
  db.prepare(
    `INSERT INTO admin_audit (id, actorId, actorEmail, action, detail, createdAt)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    `aud_${randomUUID()}`,
    input.actorId,
    input.actorEmail,
    input.action,
    input.detail ?? '',
    new Date().toISOString(),
  )
}

function csvCell(value: string | number | boolean | null): string {
  if (value == null) return ''
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function usersToCsv(): string {
  const users = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.emailVerified, u.createdAt,
        (SELECT count(*) FROM session s WHERE s.userId = u.id) AS sessionCount,
        (SELECT max(s.updatedAt) FROM session s WHERE s.userId = u.id)
          AS lastActiveAt,
        (SELECT a.providerId FROM account a WHERE a.userId = u.id
          ORDER BY a.createdAt LIMIT 1) AS provider
       FROM user u ORDER BY u.createdAt DESC LIMIT 10000`,
    )
    .all() as UserRow[]
  const header = [
    'id',
    'name',
    'email',
    'provider',
    'isAdmin',
    'createdAt',
    'lastActiveAt',
    'sessionCount',
  ]
  const lines = users.map((row) =>
    [
      row.id,
      row.name,
      row.email,
      row.provider,
      config.adminEmails.includes(row.email.toLowerCase()),
      row.createdAt,
      row.lastActiveAt,
      row.sessionCount,
    ]
      .map(csvCell)
      .join(','),
  )
  return [header.join(','), ...lines].join('\n')
}
