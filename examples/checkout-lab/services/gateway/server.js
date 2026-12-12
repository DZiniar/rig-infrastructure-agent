import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { pathToFileURL } from 'node:url'

/** Public edge for the checkout-lab stack: storefront plus the proxied API. */

const PUBLIC_DIR = new URL('./public/', import.meta.url)

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ')

function envConfig() {
  return {
    port: Number(process.env.PORT ?? 8080),
    catalogUrl: process.env.CATALOG_URL ?? 'http://127.0.0.1:8084',
    ordersUrl: process.env.ORDERS_URL ?? 'http://127.0.0.1:8081',
    paymentsUrl: process.env.PAYMENTS_URL ?? 'http://127.0.0.1:8082',
    notificationsUrl:
      process.env.NOTIFICATIONS_URL ?? 'http://127.0.0.1:8083',
    loggerUrl: process.env.LOGGER_URL ?? 'http://127.0.0.1:8085',
    activityUrl: process.env.ACTIVITY_URL ?? 'http://127.0.0.1:8090',
    internalToken: process.env.INTERNAL_TOKEN ?? 'dev-internal-token',
    adminToken: process.env.ADMIN_TOKEN ?? 'dev-admin-token',
    latencyMs: Number(process.env.MOCK_LATENCY_MS ?? 0),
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

function sendText(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 256 * 1024) throw new Error('payload_too_large')
    chunks.push(chunk)
  }
  return chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined
}

function log(config, level, message, meta) {
  void fetch(`${config.loggerUrl}/logs`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-token': config.internalToken,
    },
    body: JSON.stringify({ service: 'gateway', level, message, meta }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {})
}

async function forward(config, url, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      'x-internal-token': config.internalToken,
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(5000),
  })
  const text = await response.text()
  return {
    ok: response.ok,
    status: response.status,
    type: response.headers.get('content-type') ?? 'application/json; charset=utf-8',
    text,
  }
}

async function serveStatic(res, file, type) {
  let body
  try {
    body = await readFile(new URL(file, PUBLIC_DIR))
  } catch {
    sendJson(res, 404, { error: 'not_found' })
    return
  }
  res.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': 'no-store',
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

function relay(res, upstream) {
  sendText(res, upstream.status, upstream.text, upstream.type)
}

export function createApp(config = envConfig()) {
  return http.createServer(async (req, res) => {
    try {
      await route(req, res)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, 502, { error: 'upstream_unavailable', message })
    }
  })

  async function route(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (req.method === 'GET' && url.pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok', service: 'gateway' })
      return
    }

    if (req.method === 'GET' && STATIC_FILES[url.pathname]) {
      const [file, type] = STATIC_FILES[url.pathname]
      await serveStatic(res, file, type)
      return
    }

    await sleep(config.latencyMs)

    if (req.method === 'GET' && url.pathname === '/api') {
      sendJson(res, 200, {
        service: 'checkout-lab-gateway',
        endpoints: [
          'GET / — storefront',
          'GET /api/health',
          'GET /api/products',
          'GET /api/orders',
          'POST /api/orders',
          'GET /api/payments',
          'GET /api/notifications',
          'GET /inbox',
          'GET /api/logs',
        ],
      })
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      const targets = [
        ['catalog', `${config.catalogUrl}/healthz`],
        ['orders', `${config.ordersUrl}/healthz`],
        ['payments', `${config.paymentsUrl}/healthz`],
        ['notifications', `${config.notificationsUrl}/healthz`],
        ['logger', `${config.loggerUrl}/healthz`],
        ['activity', `${config.activityUrl}/healthz`],
      ]
      const results = await Promise.allSettled(
        targets.map(async ([name, target]) => {
          const upstream = await forward(config, target)
          return {
            name,
            ok: upstream.ok,
            detail: upstream.ok ? JSON.parse(upstream.text) : upstream.text,
          }
        }),
      )
      const services = results.map((result, index) =>
        result.status === 'fulfilled'
          ? result.value
          : { name: targets[index][0], ok: false, detail: String(result.reason) },
      )
      const healthy = services.every((service) => service.ok)
      sendJson(res, healthy ? 200 : 503, {
        status: healthy ? 'ok' : 'degraded',
        services,
      })
      return
    }

    if (req.method === 'POST' && url.pathname === '/admin/reset') {
      if (req.headers['x-admin-token'] !== config.adminToken) {
        sendJson(res, 401, { error: 'invalid_admin_token' })
        return
      }
      const targets = [
        ['catalog', `${config.catalogUrl}/internal/reset`],
        ['orders', `${config.ordersUrl}/internal/reset`],
        ['payments', `${config.paymentsUrl}/internal/reset`],
        ['notifications', `${config.notificationsUrl}/internal/reset`],
        ['logger', `${config.loggerUrl}/internal/reset`],
      ]
      const results = await Promise.allSettled(
        targets.map(async ([name, target]) => {
          const upstream = await forward(config, target, { method: 'POST' })
          return { name, ok: upstream.ok }
        }),
      )
      const services = results.map((result, index) =>
        result.status === 'fulfilled'
          ? result.value
          : { name: targets[index][0], ok: false },
      )
      log(config, 'info', 'admin reset executed', { services })
      sendJson(res, 200, { reset: services.every((service) => service.ok), services })
      return
    }

    const body = req.method === 'POST' ? await readBody(req) : undefined
    const init = { method: req.method, body }

    if (req.method === 'GET' && url.pathname === '/api/products') {
      relay(res, await forward(config, `${config.catalogUrl}/products`))
      return
    }

    let match = url.pathname.match(/^\/api\/products\/([^/]+)$/)
    if (req.method === 'GET' && match) {
      relay(
        res,
        await forward(
          config,
          `${config.catalogUrl}/products/${encodeURIComponent(match[1])}`,
        ),
      )
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/orders') {
      relay(res, await forward(config, `${config.ordersUrl}/orders`))
      return
    }

    if (req.method === 'POST' && url.pathname === '/api/orders') {
      relay(res, await forward(config, `${config.ordersUrl}/orders`, init))
      return
    }

    match = url.pathname.match(/^\/api\/orders\/([^/]+)$/)
    if (req.method === 'GET' && match) {
      relay(
        res,
        await forward(
          config,
          `${config.ordersUrl}/orders/${encodeURIComponent(match[1])}`,
        ),
      )
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/payments') {
      relay(res, await forward(config, `${config.paymentsUrl}/charges`))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/notifications') {
      relay(res, await forward(config, `${config.notificationsUrl}/messages`))
      return
    }

    if (req.method === 'GET' && url.pathname === '/inbox') {
      relay(res, await forward(config, `${config.notificationsUrl}/inbox`))
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/logs') {
      relay(
        res,
        await forward(config, `${config.loggerUrl}/logs${url.search}`),
      )
      return
    }

    if (req.method === 'GET' && url.pathname === '/api/logs/stats') {
      relay(res, await forward(config, `${config.loggerUrl}/logs/stats`))
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  }
}

export function start(config = envConfig()) {
  const server = createApp(config)
  server.listen(config.port, () => {
    console.info(`[gateway] listening on :${config.port}`)
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start()
}
