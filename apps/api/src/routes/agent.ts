import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { config } from '../config'
import { getRun } from '../project-store'
import type { AppEnv } from '../middleware/session'

/**
 * The agent service is not published. Clients reach it through this proxy, so
 * the shared agent token never leaves the server and every run is tied to an
 * authenticated session. GET /api/agent/health is a short probe; POST
 * /api/agent/run forwards the NDJSON stream unchanged, and POST
 * /api/agent/runs/:runId/approvals/:approvalId carries the user's decision
 * back to the paused tool.
 */
export const agentRoutes = new Hono<AppEnv>()

function headers(): Record<string, string> {
  return config.agentServiceToken
    ? { 'x-agent-token': config.agentServiceToken }
    : {}
}

agentRoutes.get('/agent/health', async (c) => {
  if (!config.agentServiceUrl) {
    return c.json({ ok: false, configured: false }, 503)
  }
  try {
    const response = await fetch(`${config.agentServiceUrl}/health`, {
      headers: headers(),
      signal: AbortSignal.timeout(1500),
    })
    const body = await response.text()
    return new Response(body, {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    })
  } catch {
    return c.json({ ok: false, configured: true }, 502)
  }
})

agentRoutes.post('/agent/ssh/check', async (c) => {
  if (!config.agentServiceUrl) {
    return c.json({ error: 'The agent service is not configured.' }, 503)
  }

  const session = c.get('session')
  if (!session) throw new HTTPException(401, { message: 'Not signed in.' })

  let response: Response
  try {
    response = await fetch(`${config.agentServiceUrl}/ssh/check`, {
      method: 'POST',
      headers: {
        ...headers(),
        'content-type': 'application/json',
      },
      body: await c.req.text(),
      signal: AbortSignal.timeout(25_000),
    })
  } catch {
    return c.json({ error: 'The agent service is unreachable.' }, 502)
  }

  return new Response(await response.text(), {
    status: response.status,
    headers: { 'content-type': 'application/json' },
  })
})

agentRoutes.post('/agent/runs/:runId/approvals/:approvalId', async (c) => {
  if (!config.agentServiceUrl) {
    return c.json({ error: 'The agent service is not configured.' }, 503)
  }

  const session = c.get('session')
  if (!session) throw new HTTPException(401, { message: 'Not signed in.' })

  const runId = c.req.param('runId')
  const approvalId = c.req.param('approvalId')
  const run = getRun(session.user.id, runId)
  if (!run) throw new HTTPException(404, { message: 'Run not found.' })
  if (run.status !== 'running') {
    throw new HTTPException(409, { message: 'The run has already finished.' })
  }

  const body = (await c.req.json().catch(() => null)) as
    | { decision?: unknown; scope?: unknown }
    | null
  const decision = body?.decision
  if (decision !== 'allow' && decision !== 'deny') {
    throw new HTTPException(400, { message: 'decision must be allow or deny.' })
  }
  const scope =
    decision === 'deny'
      ? 'once'
      : body?.scope === 'run' || body?.scope === 'forever'
        ? body.scope
        : 'once'

  let response: Response
  try {
    response = await fetch(
      `${config.agentServiceUrl}/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: 'POST',
        headers: {
          ...headers(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ decision, scope }),
        signal: AbortSignal.timeout(5000),
      },
    )
  } catch {
    return c.json({ error: 'The agent service is unreachable.' }, 502)
  }

  if (response.status === 404) {
    throw new HTTPException(404, { message: 'Unknown run or approval.' })
  }
  if (response.status === 409) {
    throw new HTTPException(409, { message: 'Approval already decided.' })
  }
  if (!response.ok) {
    return c.json({ error: 'The agent service rejected the decision.' }, 502)
  }
  return c.json({ ok: true })
})

agentRoutes.post('/agent/run', async (c) => {
  if (!config.agentServiceUrl) {
    return c.json({ error: 'The agent service is not configured.' }, 503)
  }

  const body = await c.req.text()
  let response: Response
  try {
    response = await fetch(`${config.agentServiceUrl}/run`, {
      method: 'POST',
      headers: {
        ...headers(),
        accept: 'application/x-ndjson',
        'content-type': 'application/json',
      },
      body,
      // Abort the upstream request when the client disconnects.
      signal: c.req.raw.signal,
    })
  } catch {
    return c.json({ error: 'The agent service is unreachable.' }, 502)
  }

  if (!response.ok || !response.body) {
    return new Response(await response.text(), {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    })
  }

  return new Response(response.body, {
    status: 200,
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
})
