# checkout-lab

A small mock shop for the Rig demo. It has a real storefront, one public
gateway, and six internal services with a real request chain. There is no
database and no external provider: everything lives in memory and resets on
restart.

The application runs on a test server with Docker Compose only; access to the
host is outside the project.

## Request chain

```
browser (storefront)
  │
  ▼
gateway :8080
  ├── catalog :8084 ◄──────────── orders
  ├── orders :8081 ──► payments :8082 ──► notifications :8083
  │                └──► notifications :8083
  └── logger :8085 ◄── gateway, orders, payments, notifications, activity

activity :8090  simulated shopper ──► catalog, orders, logger
```

Only the gateway is published. The other services are reachable only inside the
`checkout` Docker network. Service-to-service calls carry `x-internal-token`;
`POST /admin/reset` requires `x-admin-token`; the payment webhook verifies
`x-webhook-secret`.

A checkout crosses four services:

1. The storefront sends `POST /api/orders` to the gateway.
2. `orders` validates the cart and reads prices from `catalog`.
3. `orders` charges `payments`, which sends the receipt through
   `notifications` before answering.
4. `orders` sends its own confirmation through `notifications` and writes the
   outcome to `logger`; `payments` and `notifications` log their steps too.

## Services

| Service | Port | What it does |
| --- | --- | --- |
| `gateway` | 8080 | storefront, public API, health aggregation, admin reset |
| `catalog` | 8084 | product list and prices |
| `orders` | 8081 | order orchestration, in-memory order store |
| `payments` | 8082 | card charges, declined test card, receipt, signed webhook |
| `notifications` | 8083 | email/SMS capture and an HTML inbox |
| `logger` | 8085 | bounded structured log sink for the stack |
| `activity` | 8090 | simulated shoppers; one real order per minute |

## Quick start

```bash
make up        # generates .env if needed, then docker compose up -d --build
make smoke     # end-to-end check through the gateway
make ps
make logs
make down
```

Open:

- `http://localhost:18080/` — storefront (catalog, cart, orders, activity)
- `http://localhost:18080/api` — endpoint index
- `http://localhost:18080/api/health` — aggregated health
- `http://localhost:18080/api/products` — catalog
- `http://localhost:18080/api/orders` — orders
- `http://localhost:18080/api/notifications` — captured messages
- `http://localhost:18080/inbox` — HTML inbox
- `http://localhost:18080/api/logs` — recent structured logs

Place an order in the storefront, or from the shell:

```bash
curl -sS -X POST http://localhost:18080/api/orders \
  -H 'content-type: application/json' \
  -d '{"customer":"demo@example.test","items":[{"sku":"SKU-MUG","qty":2}]}'
```

Use the declined test card by adding `"card":"4000 0000 0000 0002"`.

## Simulated shoppers

`activity` keeps the shop alive without a client. After
`ACTIVITY_START_MS` (3 s by default) it picks a customer and a cart from
`catalog`, places a real order through `orders`, and then repeats every
`ACTIVITY_INTERVAL_MS` (60 s by default). Most orders succeed; one in eight uses
the declined test card, so the log stream also has a warning to inspect.

Because the order is real, it shows up in the storefront, in the orders API and
in the inbox, and the chain writes several log lines:

```
activity       alice@example.test ordered 2× Rig mug, 1× Rig cap for 43.00 EUR (ord_ab12cd34)
orders         alice@example.test ordered 2× Rig mug, 1× Rig cap (ord_ab12cd34)
payments       charged 43.00 EUR for ord_ab12cd34
payments       (receipt sent through notifications)
notifications  notification sent to alice@example.test: Receipt for order ord_ab12cd34
orders         (confirmation sent through notifications)
notifications  notification sent to alice@example.test: Order ord_ab12cd34 confirmed
```

Read the events either way:

```bash
docker logs -f checkout-lab-activity-1
curl -sS 'http://localhost:18080/api/logs?service=activity&limit=5'
```

Set `ACTIVITY_SEED` to a non-zero value to replay the same sequence across
restarts.

## Tests

Unit and service-level integration tests use only `node:test` plus the Go
standard library, no Docker:

```bash
npm test        # Node services only, no extra toolchain
make test       # Node services + activity unit tests (needs Go 1.25+)
```

The smoke test needs the stack to be running:

```bash
make up
make smoke
```

It checks aggregated health, the storefront, a successful order, a declined
card, notification capture, the orders/payments/notifications log chain, a
simulated order from `activity`, and the admin reset.

## Secrets

`.env.example` contains placeholders only. Generate real local values with:

```bash
make secrets            # writes .env, mode 600
FORCE=1 make secrets    # rotate and replace .env
```

Generated values are never printed. `.env` is git-ignored. The demo uses:

| Variable | Used by |
| --- | --- |
| `INTERNAL_TOKEN` | every service-to-service request |
| `ADMIN_TOKEN` | gateway `POST /admin/reset` |
| `PAYMENT_WEBHOOK_SECRET` | payments `POST /webhook` |

The host is expected to have its own `.env`. When the project is copied to a
server, create that file there (for example with the same script) rather than
committing it.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `GATEWAY_PORT` | `18080` | host port published by the gateway |
| `MOCK_LATENCY_MS` | `15` | artificial latency added by each service |
| `MOCK_FAILURE_RATE` | `0` | random `503` injection, `0`..`1` |
| `SEED_ORDERS` | `true` | start orders with one sample order |
| `ACTIVITY_INTERVAL_MS` | `60000` | time between two simulated orders |
| `ACTIVITY_START_MS` | `3000` | delay before the first simulated order |
| `ACTIVITY_SEED` | `0` | random seed; a fixed non-zero value replays a sequence |

Set `MOCK_FAILURE_RATE=0.1` to make the demo visibly degrade and give Rig
something to investigate.

## Reset

All state is in memory. Reset it without restarting:

```bash
curl -sS -X POST http://localhost:18080/admin/reset \
  -H "x-admin-token: $ADMIN_TOKEN"
```

`make reset` reads the token from `.env` and does the same thing.

## Structure

```
checkout-lab/
  docker-compose.yml          gateway, five services, logger, activity
  Makefile                    up / down / test / smoke / reset
  .env.example                placeholders, no real secrets
  scripts/gen-secrets.sh      generates .env with random values
  tests/smoke.sh              end-to-end test against the gateway
  services/
    gateway/                  storefront (public/), proxy, health, admin reset
    catalog/                  products
    orders/                   order flow, calls catalog + payments + notifications
    payments/                 charges, declined card, receipt, webhook
    notifications/            message capture, HTML inbox
    logger/                   structured log ingestion and query
    activity/                 simulated shopper (static Go on scratch)
```
