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

function baseConfig(urls) {
  return {
    port: 0,
    internalToken: 'test-internal-token',
    latencyMs: 0,
    failureRate: 0,
    seed: false,
    loggerUrl: '',
    ...urls,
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
  const catalog = await stub((req, res) => {
    const sku = req.url.split('/').pop()
    if (sku === 'SKU-MUG') {
      sendJson(res, 200, {
        sku: 'SKU-MUG',
        name: 'Rig mug',
        priceCents: 1200,
      })
      return
    }
    if (sku === 'SKU-STICKER') {
      sendJson(res, 200, {
        sku: 'SKU-STICKER',
        name: 'Sticker pack',
        priceCents: 300,
      })
      return
    }
    sendJson(res, 404, { error: 'unknown_sku' })
  })

  const payments = await stub(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw || '{}')
    if (String(body.card).replace(/\s+/g, '').endsWith('0002')) {
      sendJson(res, 402, { status: 'declined', code: 'card_declined' })
      return
    }
    sendJson(res, 201, { id: 'ch_test', status: 'succeeded' })
  })

  const notifications = await stub((req, res) => {
    sendJson(res, 201, { id: 'msg_test' })
  })

  return {
    catalog,
    payments,
    notifications,
    close: async () => {
      await Promise.all([
        catalog.close(),
        payments.close(),
        notifications.close(),
      ])
    },
  }
}

test('orders resolve prices, charge and notify', async (t) => {
  const stubs = await startStubs()
  t.after(() => stubs.close())

  const server = createApp(
    baseConfig({
      catalogUrl: stubs.catalog.url,
      paymentsUrl: stubs.payments.url,
      notificationsUrl: stubs.notifications.url,
    }),
  )
  t.after(() => server.close())
  const base = await listen(server)

  const response = await fetch(`${base}/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customer: 'demo@example.test',
      items: [
        { sku: 'SKU-MUG', qty: 1 },
        { sku: 'SKU-STICKER', qty: 2 },
      ],
    }),
  })
  assert.equal(response.status, 201)
  const order = await response.json()
  assert.equal(order.status, 'paid')
  assert.equal(order.totalCents, 1800)
  assert.equal(order.notification, 'sent')

  const list = await fetch(`${base}/orders`).then((res) => res.json())
  assert.equal(list.orders.length, 1)
  assert.equal(list.orders[0].id, order.id)
})

test('orders record a declined payment', async (t) => {
  const stubs = await startStubs()
  t.after(() => stubs.close())

  const server = createApp(
    baseConfig({
      catalogUrl: stubs.catalog.url,
      paymentsUrl: stubs.payments.url,
      notificationsUrl: stubs.notifications.url,
    }),
  )
  t.after(() => server.close())
  const base = await listen(server)

  const response = await fetch(`${base}/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      customer: 'demo@example.test',
      items: [{ sku: 'SKU-MUG', qty: 1 }],
      card: '4000 0000 0000 0002',
    }),
  })
  const order = await response.json()
  assert.equal(order.status, 'payment_failed')
  assert.equal(order.failureCode, 'card_declined')
})

test('orders reject unknown SKUs and unauthenticated resets', async (t) => {
  const stubs = await startStubs()
  t.after(() => stubs.close())

  const server = createApp(
    baseConfig({
      catalogUrl: stubs.catalog.url,
      paymentsUrl: stubs.payments.url,
      notificationsUrl: stubs.notifications.url,
    }),
  )
  t.after(() => server.close())
  const base = await listen(server)

  const unknown = await fetch(`${base}/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items: [{ sku: 'SKU-NOPE', qty: 1 }] }),
  })
  assert.equal(unknown.status, 400)

  const denied = await fetch(`${base}/internal/reset`, { method: 'POST' })
  assert.equal(denied.status, 401)

  const allowed = await fetch(`${base}/internal/reset`, {
    method: 'POST',
    headers: { 'x-internal-token': 'test-internal-token' },
  })
  assert.equal(allowed.status, 200)
})
