import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

/**
 * Payment provider mock.
 *
 * Cards ending in 0002 always decline, everything else succeeds. A webhook
 * endpoint verifies a shared secret, so the demo has one real authentication
 * boundary instead of only decorative configuration.
 */

function envConfig() {
  return {
    port: Number(process.env.PORT ?? 8082),
    notificationsUrl:
      process.env.NOTIFICATIONS_URL ?? 'http://127.0.0.1:8083',
    loggerUrl: process.env.LOGGER_URL ?? '',
    internalToken: process.env.INTERNAL_TOKEN ?? 'dev-internal-token',
    webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? 'dev-webhook-secret',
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
    if (size > 64 * 1024) throw new Error('payload_too_large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function hasToken(req, expected) {
  return req.headers['x-internal-token'] === expected
}

function declined(card) {
  return String(card ?? '').replace(/\s+/g, '').endsWith('0002')
}

/** Fire-and-forget structured log; never blocks the charge path. */
function log(config, level, message, meta) {
  if (!config.loggerUrl) return
  void fetch(`${config.loggerUrl}/logs`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-token': config.internalToken,
    },
    body: JSON.stringify({ service: 'payments', level, message, meta }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {})
}

/** Downstream receipt: payments notifies, notifications records the message. */
function sendReceipt(config, charge, customer) {
  if (!config.notificationsUrl) return
  const last4 = charge.card.slice(-4)
  void fetch(`${config.notificationsUrl}/notify`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-token': config.internalToken,
    },
    body: JSON.stringify({
      channel: 'email',
      to: customer,
      subject: `Receipt for order ${charge.orderId}`,
      body: `${(charge.amount / 100).toFixed(2)} ${charge.currency} charged to the card ending ${last4}`,
      orderId: charge.orderId,
    }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {})
}

export function createApp(config = envConfig()) {
  const charges = []
  const webhookEvents = []

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (url.pathname === '/healthz') {
      sendJson(res, 200, {
        status: 'ok',
        service: 'payments',
        charges: charges.length,
      })
      return
    }

    if (Math.random() < config.failureRate) {
      sendJson(res, 503, { error: 'injected_failure', service: 'payments' })
      return
    }

    await sleep(config.latencyMs)

    if (req.method === 'POST' && url.pathname === '/charge') {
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

      if (!Number.isInteger(body.amount) || body.amount <= 0) {
        sendJson(res, 400, { error: 'amount_must_be_positive_integer' })
        return
      }

      const charge = {
        id: `ch_${randomUUID().slice(0, 8)}`,
        orderId: body.orderId ?? null,
        customer:
          typeof body.customer === 'string' && body.customer.trim()
            ? body.customer.trim()
            : 'guest@example.test',
        amount: body.amount,
        currency: body.currency ?? 'EUR',
        card: String(body.card ?? '4242 4242 4242 4242').replace(/\s+/g, ''),
      }
      const last4 = charge.card.slice(-4)

      if (declined(charge.card)) {
        const failed = { ...charge, status: 'declined', code: 'card_declined' }
        charges.push(failed)
        log(
          config,
          'warn',
          `card ending ${last4} declined for ${charge.orderId}`,
          {
            orderId: charge.orderId,
            customer: charge.customer,
            amount: charge.amount,
            cardLast4: last4,
            code: failed.code,
          },
        )
        sendJson(res, 402, failed)
        return
      }

      const succeeded = { ...charge, status: 'succeeded' }
      charges.push(succeeded)
      log(
        config,
        'info',
        `charged ${(charge.amount / 100).toFixed(2)} ${charge.currency} for ${charge.orderId}`,
        {
          orderId: charge.orderId,
          customer: charge.customer,
          chargeId: charge.id,
          amount: charge.amount,
          currency: charge.currency,
          cardLast4: last4,
        },
      )
      sendReceipt(config, succeeded, charge.customer)
      sendJson(res, 201, succeeded)
      return
    }

    if (req.method === 'POST' && url.pathname === '/webhook') {
      if (req.headers['x-webhook-secret'] !== config.webhookSecret) {
        sendJson(res, 401, { error: 'invalid_webhook_secret' })
        return
      }
      let body
      try {
        body = await readJson(req)
      } catch {
        sendJson(res, 400, { error: 'invalid_json' })
        return
      }
      const event = {
        id: `evt_${randomUUID().slice(0, 8)}`,
        type: body.type ?? 'unknown',
        receivedAt: new Date().toISOString(),
      }
      webhookEvents.push(event)
      sendJson(res, 202, event)
      return
    }

    if (req.method === 'GET' && url.pathname === '/charges') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      sendJson(res, 200, { charges })
      return
    }

    if (req.method === 'POST' && url.pathname === '/internal/reset') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      charges.length = 0
      webhookEvents.length = 0
      sendJson(res, 200, { reset: true })
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  })
}

export function start(config = envConfig()) {
  const server = createApp(config)
  server.listen(config.port, () => {
    console.info(`[payments] listening on :${config.port}`)
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start()
}
