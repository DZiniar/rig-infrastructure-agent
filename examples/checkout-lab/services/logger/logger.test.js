import assert from 'node:assert/strict'
import test from 'node:test'
import { createApp } from './server.js'

function baseConfig(overrides = {}) {
  return {
    port: 0,
    internalToken: 'test-internal-token',
    latencyMs: 0,
    failureRate: 0,
    ...overrides,
  }
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${server.address().port}`)
    })
  })
}

test('logger ingests and filters structured events', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const headers = {
    'content-type': 'application/json',
    'x-internal-token': 'test-internal-token',
  }

  const first = await fetch(`${base}/logs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      service: 'orders',
      level: 'info',
      message: 'order paid',
      meta: { orderId: 'ord_1' },
    }),
  })
  assert.equal(first.status, 202)
  assert.equal((await first.json()).service, 'orders')

  await fetch(`${base}/logs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      service: 'payments',
      level: 'warn',
      message: 'card declined',
    }),
  })

  const all = await fetch(`${base}/logs`, { headers }).then((res) => res.json())
  assert.equal(all.events.length, 2)

  const filtered = await fetch(`${base}/logs?service=payments`, {
    headers,
  }).then((res) => res.json())
  assert.equal(filtered.events.length, 1)
  assert.equal(filtered.events[0].level, 'warn')

  const stats = await fetch(`${base}/logs/stats`, { headers }).then((res) =>
    res.json(),
  )
  assert.equal(stats.stats.total, 2)
  assert.equal(stats.stats.byLevel.warn, 1)
})

test('logger rejects missing or invalid tokens', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const denied = await fetch(`${base}/logs`, { method: 'POST' })
  assert.equal(denied.status, 401)

  const readDenied = await fetch(`${base}/logs`)
  assert.equal(readDenied.status, 401)
})
