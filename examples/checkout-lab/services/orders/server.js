import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

/**
 * Order orchestration mock.
 *
 * Reads prices from the catalog, charges the payment mock and sends a
 * notification. State is in memory and disappears when the process restarts.
 */

function envConfig() {
  return {
    port: Number(process.env.PORT ?? 8081),
    catalogUrl: process.env.CATALOG_URL ?? 'http://127.0.0.1:8084',
    paymentsUrl: process.env.PAYMENTS_URL ?? 'http://127.0.0.1:8082',
    notificationsUrl:
      process.env.NOTIFICATIONS_URL ?? 'http://127.0.0.1:8083',
    loggerUrl: process.env.LOGGER_URL ?? '',
    internalToken: process.env.INTERNAL_TOKEN ?? 'dev-internal-token',
    latencyMs: Number(process.env.MOCK_LATENCY_MS ?? 0),
    failureRate: Number(process.env.MOCK_FAILURE_RATE ?? 0),
    seed: process.env.SEED_ORDERS !== 'false',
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
    if (size > 64 * 1024) throw new Error('payload_too_large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function hasToken(req, expected) {
  return req.headers['x-internal-token'] === expected
}

function itemSummary(items) {
  return items.map((item) => `${item.qty}× ${item.name}`).join(', ')
}

function seededOrders() {
  return [
    {
      id: 'ord_seed_1001',
      customer: 'demo@example.test',
      items: [
        { sku: 'SKU-TSHIRT', qty: 1, name: 'Rig T-shirt', priceCents: 1900 },
      ],
      totalCents: 1900,
      currency: 'EUR',
      status: 'paid',
      paymentId: 'ch_seed_1001',
      createdAt: new Date(Date.now() - 1000 * 60 * 45).toISOString(),
    },
  ]
}

/** Fire-and-forget structured log; never blocks the request path. */
function log(config, level, message, meta) {
  if (!config.loggerUrl) return
  void fetch(`${config.loggerUrl}/logs`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-token': config.internalToken,
    },
    body: JSON.stringify({ service: 'orders', level, message, meta }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {})
}

async function fetchJson(url, config, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-internal-token': config.internalToken,
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(5000),
  })
  const text = await response.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = { raw: text }
  }
  return { ok: response.ok, status: response.status, body }
}

export function createApp(config = envConfig()) {
  let orders = config.seed ? seededOrders() : []

  return http.createServer(async (req, res) => {
    try {
      await route(req, res)
    } catch (error) {
      sendJson(res, 500, {
        error: 'internal_error',
        message: error instanceof Error ? error.message : String(error),
      })
    }
  })

  async function route(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (url.pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok', service: 'orders', orders: orders.length })
      return
    }

    if (Math.random() < config.failureRate) {
      sendJson(res, 503, { error: 'injected_failure', service: 'orders' })
      return
    }

    await sleep(config.latencyMs)

    if (req.method === 'GET' && url.pathname === '/orders') {
      sendJson(res, 200, { orders })
      return
    }

    if (req.method === 'POST' && url.pathname === '/orders') {
      let body
      try {
        body = await readJson(req)
      } catch {
        sendJson(res, 400, { error: 'invalid_json' })
        return
      }

      const customer =
        typeof body.customer === 'string' && body.customer.trim()
          ? body.customer.trim().slice(0, 200)
          : 'guest@example.test'
      if (!Array.isArray(body.items) || body.items.length === 0) {
        sendJson(res, 400, { error: 'items_are_required' })
        return
      }
      if (body.items.length > 20) {
        sendJson(res, 400, { error: 'too_many_items' })
        return
      }

      const items = []
      for (const item of body.items) {
        const sku = typeof item.sku === 'string' ? item.sku.trim() : ''
        const qty = Number(item.qty)
        if (!sku || !Number.isInteger(qty) || qty < 1 || qty > 99) {
          sendJson(res, 400, { error: 'invalid_item', item })
          return
        }
        const product = await fetchJson(
          `${config.catalogUrl}/products/${encodeURIComponent(sku)}`,
          config,
        )
        if (!product.ok) {
          sendJson(res, 400, { error: 'unknown_sku', sku })
          return
        }
        items.push({
          sku,
          qty,
          name: product.body.name,
          priceCents: product.body.priceCents,
        })
      }

      const totalCents = items.reduce(
        (sum, item) => sum + item.priceCents * item.qty,
        0,
      )
      const order = {
        id: `ord_${randomUUID().slice(0, 8)}`,
        customer,
        items,
        totalCents,
        currency: 'EUR',
        status: 'pending',
        createdAt: new Date().toISOString(),
      }

      const charge = await fetchJson(`${config.paymentsUrl}/charge`, config, {
        method: 'POST',
        body: JSON.stringify({
          orderId: order.id,
          customer,
          amount: totalCents,
          currency: order.currency,
          card: body.card ?? '4242 4242 4242 4242',
        }),
      })

      if (!charge.ok || charge.body?.status !== 'succeeded') {
        order.status = 'payment_failed'
        order.failureCode = charge.body?.code ?? 'payment_error'
        orders.push(order)
        log(
          config,
          'warn',
          `payment failed for ${order.id} (${customer}): ${itemSummary(items)}`,
          {
            orderId: order.id,
            customer,
            items: items.map(({ sku, name, qty }) => ({ sku, name, qty })),
            code: order.failureCode,
          },
        )
        sendJson(res, 201, order)
        return
      }

      order.status = 'paid'
      order.paymentId = charge.body.id

      const notification = await fetchJson(
        `${config.notificationsUrl}/notify`,
        config,
        {
          method: 'POST',
          body: JSON.stringify({
            to: customer,
            subject: `Order ${order.id} confirmed`,
            body: `${items.length} item(s), ${(totalCents / 100).toFixed(2)} EUR`,
            orderId: order.id,
          }),
        },
      ).catch(() => ({ ok: false, body: null }))

      order.notification = notification.ok ? 'sent' : 'failed'
      orders.push(order)
      log(
        config,
        'info',
        `${customer} ordered ${itemSummary(items)} (${order.id})`,
        {
          orderId: order.id,
          customer,
          items: items.map(({ sku, name, qty }) => ({ sku, name, qty })),
          totalCents,
          currency: order.currency,
          paymentId: order.paymentId,
          notification: order.notification,
        },
      )
      sendJson(res, 201, order)
      return
    }

    const match = url.pathname.match(/^\/orders\/([^/]+)$/)
    if (req.method === 'GET' && match) {
      const order = orders.find((item) => item.id === match[1])
      if (!order) {
        sendJson(res, 404, { error: 'order_not_found' })
        return
      }
      sendJson(res, 200, order)
      return
    }

    if (req.method === 'POST' && url.pathname === '/internal/reset') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      orders = config.seed ? seededOrders() : []
      sendJson(res, 200, { reset: true, orders: orders.length })
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  }
}

export function start(config = envConfig()) {
  const server = createApp(config)
  server.listen(config.port, () => {
    console.info(`[orders] listening on :${config.port}`)
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start()
}
