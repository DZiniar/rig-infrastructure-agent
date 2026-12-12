import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './server.js'

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

async function stub(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${server.address().port}`)
    })
  })
}

async function startStubs() {
  const health = (name) => (req, res) => {
    if (req.url === '/healthz') {
      sendJson(res, 200, { status: 'ok', service: name })
      return
    }
    if (req.url === '/internal/reset') {
      sendJson(res, 200, { reset: true })
      return
    }
    sendJson(res, 404, { error: 'not_found' })
  }

  const catalog = await stub((req, res) => {
    if (req.url === '/products') {
      sendJson(res, 200, { products: [{ sku: 'SKU-MUG' }] })
      return
    }
    health('catalog')(req, res)
  })

  const orders = await stub((req, res) => {
    if (req.url === '/orders' && req.method === 'GET') {
      sendJson(res, 200, { orders: [{ id: 'ord_1' }] })
      return
    }
    health('orders')(req, res)
  })

  const payments = await stub(health('payments'))
  const notifications = await stub(health('notifications'))
  const activity = await stub(health('activity'))

  const logger = await stub((req, res) => {
    if (req.method === 'POST' && req.url === '/logs') {
      sendJson(res, 202, { id: 'log_1' })
      return
    }
    if (req.url.startsWith('/logs?') || req.url === '/logs') {
      sendJson(res, 200, { events: [], stats: { total: 0 } })
      return
    }
    health('logger')(req, res)
  })

  return {
    catalog,
    orders,
    payments,
    notifications,
    activity,
    logger,
    close: async () => {
      await Promise.all([
        catalog.close(),
        orders.close(),
        payments.close(),
        notifications.close(),
        activity.close(),
        logger.close(),
      ])
    },
  }
}

function baseConfig(stubs) {
  return {
    port: 0,
    catalogUrl: stubs.catalog.url,
    ordersUrl: stubs.orders.url,
    paymentsUrl: stubs.payments.url,
    notificationsUrl: stubs.notifications.url,
    loggerUrl: stubs.logger.url,
    activityUrl: stubs.activity.url,
    internalToken: 'test-internal-token',
    adminToken: 'test-admin-token',
    latencyMs: 0,
  }
}

test('gateway aggregates health and proxies reads', async (t) => {
  const stubs = await startStubs()
  t.after(() => stubs.close())

  const server = createApp(baseConfig(stubs))
  t.after(() => server.close())
  const base = await listen(server)

  const health = await fetch(`${base}/api/health`).then((res) => res.json())
  assert.equal(health.status, 'ok')
  assert.equal(health.services.length, 6)

  const orders = await fetch(`${base}/api/orders`).then((res) => res.json())
  assert.equal(orders.orders[0].id, 'ord_1')

  const logs = await fetch(`${base}/api/logs?limit=5`).then((res) => res.json())
  assert.deepEqual(logs.events, [])
})

test('gateway serves the storefront and its assets', async (t) => {
  const stubs = await startStubs()
  t.after(() => stubs.close())

  const server = createApp(baseConfig(stubs))
  t.after(() => server.close())
  const base = await listen(server)

  const page = await fetch(`${base}/`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /text\/html/)
  const html = await page.text()
  assert.match(html, /Rig Shop/)
  assert.match(html, /Placing order|Place order/)

  const script = await fetch(`${base}/app.js`)
  assert.equal(script.status, 200)
  assert.match(script.headers.get('content-type'), /javascript/)

  const css = await fetch(`${base}/style.css`)
  assert.equal(css.status, 200)
  assert.match(css.headers.get('content-type'), /text\/css/)
})

test('gateway admin reset requires the admin token', async (t) => {
  const stubs = await startStubs()
  t.after(() => stubs.close())

  const server = createApp(baseConfig(stubs))
  t.after(() => server.close())
  const base = await listen(server)

  const denied = await fetch(`${base}/admin/reset`, { method: 'POST' })
  assert.equal(denied.status, 401)

  const allowed = await fetch(`${base}/admin/reset`, {
    method: 'POST',
    headers: { 'x-admin-token': 'test-admin-token' },
  })
  assert.equal(allowed.status, 200)
  const body = await allowed.json()
  assert.equal(body.reset, true)
})
