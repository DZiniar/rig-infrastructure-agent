import assert from 'node:assert/strict'
import test from 'node:test'
import { createApp } from './server.js'

function baseConfig(overrides = {}) {
  return {
    port: 0,
    internalToken: 'test-internal-token',
    webhookSecret: 'test-webhook-secret',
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

test('payments charge cards and decline the 0002 test card', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const headers = {
    'content-type': 'application/json',
    'x-internal-token': 'test-internal-token',
  }

  const paid = await fetch(`${base}/charge`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ orderId: 'ord_1', amount: 1900 }),
  })
  assert.equal(paid.status, 201)
  assert.equal((await paid.json()).status, 'succeeded')

  const declined = await fetch(`${base}/charge`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      orderId: 'ord_2',
      amount: 1900,
      card: '4000 0000 0000 0002',
    }),
  })
  assert.equal(declined.status, 402)
  assert.equal((await declined.json()).code, 'card_declined')
})

test('payment webhook verifies the shared secret', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const denied = await fetch(`${base}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'charge.succeeded' }),
  })
  assert.equal(denied.status, 401)

  const accepted = await fetch(`${base}/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-webhook-secret': 'test-webhook-secret',
    },
    body: JSON.stringify({ type: 'charge.succeeded' }),
  })
  assert.equal(accepted.status, 202)
  assert.equal((await accepted.json()).type, 'charge.succeeded')
})
