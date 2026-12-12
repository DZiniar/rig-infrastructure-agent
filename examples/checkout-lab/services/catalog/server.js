import http from 'node:http'
import { pathToFileURL } from 'node:url'

/** Tiny in-memory product catalog. No database, no persistence. */
const seed = [
  { sku: 'SKU-TSHIRT', name: 'Rig T-shirt', priceCents: 1900, currency: 'EUR' },
  { sku: 'SKU-MUG', name: 'Rig mug', priceCents: 1200, currency: 'EUR' },
  { sku: 'SKU-HOODIE', name: 'Rig hoodie', priceCents: 4900, currency: 'EUR' },
  { sku: 'SKU-CAP', name: 'Rig cap', priceCents: 2400, currency: 'EUR' },
  { sku: 'SKU-STICKER', name: 'Sticker pack', priceCents: 300, currency: 'EUR' },
]

function envConfig() {
  return {
    port: Number(process.env.PORT ?? 8084),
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

function hasToken(req, expected) {
  return req.headers['x-internal-token'] === expected
}

export function createApp(config = envConfig()) {
  let products = structuredClone(seed)

  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (url.pathname === '/healthz') {
      sendJson(res, 200, { status: 'ok', service: 'catalog', products: products.length })
      return
    }

    if (Math.random() < config.failureRate) {
      sendJson(res, 503, { error: 'injected_failure', service: 'catalog' })
      return
    }

    await sleep(config.latencyMs)

    if (req.method === 'GET' && url.pathname === '/products') {
      sendJson(res, 200, { products })
      return
    }

    const match = url.pathname.match(/^\/products\/([^/]+)$/)
    if (req.method === 'GET' && match) {
      const sku = decodeURIComponent(match[1])
      const product = products.find((item) => item.sku === sku)
      if (!product) {
        sendJson(res, 404, { error: 'unknown_sku', sku })
        return
      }
      sendJson(res, 200, product)
      return
    }

    if (req.method === 'POST' && url.pathname === '/internal/reset') {
      if (!hasToken(req, config.internalToken)) {
        sendJson(res, 401, { error: 'invalid_internal_token' })
        return
      }
      products = structuredClone(seed)
      sendJson(res, 200, { reset: true, products: products.length })
      return
    }

    sendJson(res, 404, { error: 'not_found' })
  })
}

export function start(config = envConfig()) {
  const server = createApp(config)
  server.listen(config.port, () => {
    console.info(`[catalog] listening on :${config.port}`)
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start()
}
