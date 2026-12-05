import { Hono } from 'hono'
import { config } from '../config'
import type { AppEnv } from '../middleware/session'

/**
 * The agent service is not published. Clients reach it through this proxy, so
 * the shared agent token never leaves the server and every run is tied to an
 * authenticated session. GET /api/agent/health is a short probe; POST
 * /api/agent/run forwards the NDJSON stream unchanged.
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
