import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

/**
 * Central log sink mock.
 *
 * Services and the gateway post structured events here. The store is a bounded
 * in-memory ring buffer, so the demo can show recent logs without a database.
 */
const MAX_EVENTS = 500
const LEVELS = new Set(['debug', 'info', 'warn', 'error'])

function envConfig() {
  return {
    port: Number(process.env.PORT ?? 8085),
    internalToken: process.env.INTERNAL_TOKEN ?? 'dev-internal-token',
    latencyMs: Number(process.env.MOCK_LATENCY_MS ?? 0),
    failureRate: Number(process.env.MOCK_FAILURE_RATE ?? 0),
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  res.end(payload)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 128 * 1024) throw new Error('payload_too_large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function hasToken(req, expected) {
  return req.headers['x-internal-token'] === expected
}

function statsFor(events) {
  const byService = {}
  const byLevel = { debug: 0, info: 0, warn: 0, error: 0 }
  for (const event of events) {
    byService[event.service] = (byService[event.service] ?? 0) + 1
    byLevel[event.level] = (byLevel[event.level] ?? 0) + 1
  }
  return { total: events.length, byService, byLevel }
}

export function createApp(config = envConfig()) {
  /** Oldest first; trimming always removes the head. */
  const events = []

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (url.pathname === '/healthz') {
      sendJson(res, 200, {
        status: 'ok',
        service: 'logger',
        events: events.length,
      })
      return
    }

    if (Math.random() < config.failureRate) {
      sendJson(res, 503, { error: 'injected_failure', service: 'logger' })
      return
    }

    await sleep(config.latencyMs)

    if (req.method === 'POST' && url.pathname === '/logs') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }

      let body
      try {
        body = await readJson(req)
      } catch {
        sendJson(res, 400, { error: 'invalid_json' })
        return
      }

      if (typeof body.service !== 'string' || !body.service.trim()) {
        sendJson(res, 400, { error: 'service_is_required' })
        return
      }
      const level = typeof body.level === 'string' ? body.level : 'info'
      if (!LEVELS.has(level)) {
        sendJson(res, 400, { error: 'unknown_level' })
        return
      }
      if (typeof body.message !== 'string' || !body.message.trim()) {
        sendJson(res, 400, { error: 'message_is_required' })
        return
      }

      const event = {
        id: `log_${randomUUID().slice(0, 8)}`,
        service: body.service.trim().slice(0, 64),
        level,
        message: body.message.trim().slice(0, 2000),
        meta: body.meta && typeof body.meta === 'object' ? body.meta : undefined,
        receivedAt: new Date().toISOString(),
      }
      events.push(event)
      if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS)
      sendJson(res, 202, event)
      return
    }

    if (req.method === 'GET' && url.pathname === '/logs') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      const service = url.searchParams.get('service')
      const level = url.searchParams.get('level')
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), MAX_EVENTS)
      const filtered = events
        .filter((event) => !service || event.service === service)
        .filter((event) => !level || event.level === level)
        .slice(-limit)
      sendJson(res, 200, {
        events: filtered,
        stats: statsFor(events),
        capacity: MAX_EVENTS,
      })
      return
    }

    if (req.method === 'GET' && url.pathname === '/logs/stats') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      sendJson(res, 200, { stats: statsFor(events), capacity: MAX_EVENTS })
      return
    }

    if (req.method === 'POST' && url.pathname === '/internal/reset') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      events.length = 0
      sendJson(res, 200, { reset: true })
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  })
}

export function start(config = envConfig()) {
  const server = createApp(config)
  server.listen(config.port, () => {
    console.info(`[logger] listening on :${config.port}`)
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start()
}
