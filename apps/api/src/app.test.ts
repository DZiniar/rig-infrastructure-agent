import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Route-level smoke tests. Health and config must work without a migrated
 * database, so they are safe to call on a fresh checkout.
 */
const databaseDirectory = mkdtempSync(join(tmpdir(), 'rig-app-test-'))
process.env.AUTH_DB_PATH = join(databaseDirectory, 'auth.db')
process.env.AGENT_SERVICE_URL = ''
process.env.DEMO_ACCESS = 'false'
process.env.GOOGLE_CLIENT_ID = ''
process.env.GOOGLE_CLIENT_SECRET = ''
process.env.GITHUB_CLIENT_ID = ''
process.env.GITHUB_CLIENT_SECRET = ''

const { app } = await import('./app')
const { db } = await import('./db')

afterAll(() => {
  db.close()
  rmSync(databaseDirectory, { recursive: true, force: true })
})

describe('GET /api/health', () => {
  it('reports the service and whether the agent proxy is configured', async () => {
    const response = await app.request('/api/health')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      service: 'rig-api',
      agentServiceEnabled: false,
    })
  })
})

describe('GET /api/config', () => {
  it('returns only public runtime options', async () => {
    const response = await app.request('/api/config')
    const body = (await response.json()) as Record<string, unknown>

    expect(response.status).toBe(200)
    expect(body).toEqual({
      socialProviders: [],
      demoAccess: false,
      demo: null,
      agentEnabled: false,
      adminUrl: null,
    })
  })
})

describe('unknown routes', () => {
  it('returns the JSON 404 shape', async () => {
    const response = await app.request('/api/does-not-exist')

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Not found' })
  })
})

describe('approval decisions', () => {
  it('requires a session before reaching the agent proxy', async () => {
    const response = await app.request('/api/agent/runs/run_1/approvals/a1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'allow', scope: 'once' }),
    })

    expect(response.status).toBe(401)
  })
})
