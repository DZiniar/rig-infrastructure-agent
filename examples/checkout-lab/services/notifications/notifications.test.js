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

test('notifications capture messages and render a safe inbox', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const created = await fetch(`${base}/notify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-token': 'test-internal-token',
    },
    body: JSON.stringify({
      to: 'demo@example.test',
      subject: 'Order <confirmed>',
      body: 'One mug',
      orderId: 'ord_1',
    }),
  })
  assert.equal(created.status, 201)

  const messages = await fetch(`${base}/messages`).then((res) => res.json())
  assert.equal(messages.messages.length, 1)
  assert.equal(messages.messages[0].to, 'demo@example.test')

  const html = await fetch(`${base}/inbox`).then((res) => res.text())
  assert.match(html, /Order &lt;confirmed&gt;/)
  assert.doesNotMatch(html, /Order <confirmed>/)
})

test('notifications reject calls without the internal token', async (t) => {
  const server = createApp(baseConfig())
  t.after(() => server.close())
  const base = await listen(server)

  const denied = await fetch(`${base}/notify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to: 'a@b.test', subject: 'x' }),
  })
  assert.equal(denied.status, 401)
})
