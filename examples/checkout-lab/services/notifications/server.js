import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

/**
 * Email/SMS mock. Messages stay in memory and are rendered as an HTML inbox so
 * the demo can show that a notification was "sent" without an SMTP server.
 */
const MAX_MESSAGES = 100

function envConfig() {
  return {
    port: Number(process.env.PORT ?? 8083),
    loggerUrl: process.env.LOGGER_URL ?? '',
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

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
    'cache-control': 'no-store',
  })
  res.end(html)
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

/** Fire-and-forget structured log; never blocks the request path. */
function log(config, level, message, meta) {
  if (!config.loggerUrl) return
  void fetch(`${config.loggerUrl}/logs`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-token': config.internalToken,
    },
    body: JSON.stringify({ service: 'notifications', level, message, meta }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => {})
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderInbox(messages) {
  const rows = messages
    .slice()
    .reverse()
    .map(
      (message) => `
        <tr>
          <td><span class="tag">${escapeHtml(message.channel)}</span></td>
          <td>${escapeHtml(message.to)}</td>
          <td><strong>${escapeHtml(message.subject)}</strong><br><span class="muted">${escapeHtml(message.body)}</span></td>
          <td class="muted">${escapeHtml(message.createdAt)}</td>
        </tr>`,
    )
    .join('')

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>checkout-lab inbox</title>
  <style>
    body { font: 14px/1.5 ui-sans-serif, system-ui, sans-serif; margin: 40px; color: #111; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    p { color: #666; margin: 0 0 24px; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border-bottom: 1px solid #e5e5e5; padding: 10px 12px; text-align: left; vertical-align: top; }
    th { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #777; }
    .tag { display: inline-block; border: 1px solid #ccc; border-radius: 4px; padding: 0 6px; font-size: 11px; }
    .muted { color: #777; font-size: 12px; }
    .empty { padding: 32px; text-align: center; color: #777; border: 1px dashed #ccc; border-radius: 8px; }
  </style>
</head>
<body>
  <h1>checkout-lab inbox</h1>
  <p>${messages.length} message${messages.length === 1 ? '' : 's'} captured by the notifications mock.</p>
  ${
    messages.length === 0
      ? '<div class="empty">No messages yet. Place an order through the gateway.</div>'
      : `<table>
    <thead><tr><th>Channel</th><th>To</th><th>Message</th><th>Created</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
  }
</body>
</html>`
}

export function createApp(config = envConfig()) {
  const messages = []

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (url.pathname === '/healthz') {
      sendJson(res, 200, {
        status: 'ok',
        service: 'notifications',
        messages: messages.length,
      })
      return
    }

    if (Math.random() < config.failureRate) {
      sendJson(res, 503, { error: 'injected_failure', service: 'notifications' })
      return
    }

    await sleep(config.latencyMs)

    if (req.method === 'POST' && url.pathname === '/notify') {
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
      if (typeof body.to !== 'string' || typeof body.subject !== 'string') {
        sendJson(res, 400, { error: 'to_and_subject_are_required' })
        return
      }

      const message = {
        id: `msg_${randomUUID().slice(0, 8)}`,
        channel: body.channel === 'sms' ? 'sms' : 'email',
        to: body.to.trim().slice(0, 200),
        subject: body.subject.trim().slice(0, 200),
        body: String(body.body ?? '').slice(0, 2000),
        orderId: body.orderId ?? null,
        createdAt: new Date().toISOString(),
      }
      messages.push(message)
      if (messages.length > MAX_MESSAGES) {
        messages.splice(0, messages.length - MAX_MESSAGES)
      }
      console.info(`[notifications] ${message.channel} -> ${message.to}: ${message.subject}`)
      log(
        config,
        'info',
        `notification sent to ${message.to}: ${message.subject}`,
        {
          messageId: message.id,
          channel: message.channel,
          to: message.to,
          orderId: message.orderId,
        },
      )
      sendJson(res, 201, message)
      return
    }

    if (req.method === 'GET' && url.pathname === '/messages') {
      sendJson(res, 200, { messages, capacity: MAX_MESSAGES })
      return
    }

    if (req.method === 'GET' && url.pathname === '/inbox') {
      sendHtml(res, 200, renderInbox(messages))
      return
    }

    if (req.method === 'POST' && url.pathname === '/internal/reset') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      messages.length = 0
      sendJson(res, 200, { reset: true })
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  })
}

export function start(config = envConfig()) {
  const server = createApp(config)
  server.listen(config.port, () => {
    console.info(`[notifications] listening on :${config.port}`)
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start()
}
