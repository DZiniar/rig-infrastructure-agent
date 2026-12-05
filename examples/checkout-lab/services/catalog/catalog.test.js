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

test('catalog lists and resolves products', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const list = await fetch(`${base}/products`).then((res) => res.json())
  assert.equal(list.products.length, 3)

  const product = await fetch(`${base}/products/SKU-MUG`).then((res) => res.json())
  assert.equal(product.name, 'Rig mug')
  assert.equal(product.priceCents, 1200)

  const missing = await fetch(`${base}/products/SKU-NOPE`)
  assert.equal(missing.status, 404)
})

test('catalog reset requires the internal token', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const denied = await fetch(`${base}/internal/reset`, { method: 'POST' })
  assert.equal(denied.status, 401)

  const allowed = await fetch(`${base}/internal/reset`, {
    method: 'POST',
    headers: { 'x-internal-token': 'test-internal-token' },
  })
  assert.equal(allowed.status, 200)
  assert.equal((await allowed.json()).reset, true)
})
