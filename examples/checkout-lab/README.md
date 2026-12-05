# checkout-lab

A small mock checkout platform for the Rig demo. Six services, one public
gateway, no database and no external providers. Everything runs in memory on a
test server and resets on restart.

It is meant to run on a test server. The application itself only needs Docker
Compose; access to the host is outside the project.

## Services

| Service | Port | What it fakes |
| --- | --- | --- |
| `gateway` | 8080 | public API, health aggregation, admin reset |
| `orders` | 8081 | order orchestration and in-memory order store |
| `payments` | 8082 | card charges, declined test card, signed webhook |
| `notifications` | 8083 | email/SMS capture and an HTML inbox |
| `logger` | 8085 | bounded structured log sink for the stack |
| `catalog` | 8084 | product list and prices |

```
client
  │
  ▼
gateway :8080
  ├── catalog        :8084
  ├── orders         :8081 ──► payments :8082
  │                       └──► notifications :8083
  └── logger         :8085  ◄── orders, gateway
```

Only the gateway is published. The other services are reachable only inside the
`checkout` Docker network. Service-to-service calls carry `x-internal-token`;
`POST /admin/reset` requires `x-admin-token`; the payment webhook verifies
`x-webhook-secret`.

## Quick start

```bash
make up        # generates .env if needed, then docker compose up -d --build
make smoke     # end-to-end check through the gateway
make ps
make logs
make down
```

Open:

- `http://localhost:18080/` — gateway index
- `http://localhost:18080/api/health` — aggregated health
- `http://localhost:18080/api/products` — catalog
- `http://localhost:18080/api/orders` — orders
- `http://localhost:18080/api/notifications` — captured messages
- `http://localhost:18080/inbox` — HTML inbox
- `http://localhost:18080/api/logs` — recent structured logs

Place an order:

```bash
curl -sS -X POST http://localhost:18080/api/orders \
  -H 'content-type: application/json' \
  -d '{"customer":"demo@example.test","items":[{"sku":"SKU-MUG","qty":2}]}'
```

Use the declined test card by adding `"card":"4000 0000 0000 0002"`.

## Tests

Unit and service-level integration tests use only `node:test`, no Docker:

```bash
npm test        # or make test
```

The smoke test needs the stack to be running:

```bash
make up
make smoke
```

It checks aggregated health, a successful order, a declined card, notification
capture, logger ingestion and the admin reset.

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
  docker-compose.yml          six services on one bridge network
  Makefile                    up / down / test / smoke / reset
  .env.example                placeholders, no real secrets
  scripts/gen-secrets.sh      generates .env with random values
  tests/smoke.sh              end-to-end test against the gateway
  services/
    gateway/                  proxy, health, admin reset
    catalog/                  products
    orders/                   order flow, calls payments + notifications
    payments/                  charges, declined card, webhook
    notifications/            message capture, HTML inbox
    logger/                   structured log ingestion and query
```
