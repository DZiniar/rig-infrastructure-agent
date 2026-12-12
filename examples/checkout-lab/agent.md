# checkout-lab

Тестовая mock-платформа оформления заказов для демонстрации Rig: семь микросервисов, один публичный gateway, без БД и внешних провайдеров. Всё хранится в памяти процессов и сбрасывается при рестарте.

## Что нужно знать агенту

- Environment: development
- Platform: Local · kind-rig-dev
- Workspace: /home/sonya/Projects/workfinding/demo2/examples/checkout-lab
- Remote mirror: admin@vps, /home/admin/rig/examples/checkout-lab

## Сервисы

| Сервис | Порт | Роль |
|---|---|---|
| `gateway` | 8080 | публичный API, агрегация health, admin reset |
| `orders` | 8081 | оркестрация заказа, in-memory хранилище |
| `payments` | 8082 | списания, declined-карта, подписанный webhook |
| `notifications` | 8083 | захват email/SMS, HTML-inbox |
| `catalog` | 8084 | список товаров и цены |
| `logger` | 8085 | bounded-буфер структурированных логов (до 500) |
| `noise` | 8090 | только health; генератор случайных логов |

Только `gateway` публикуется на хост (`GATEWAY_PORT`, по умолчанию `18080`). Остальные доступны только внутри bridge-сети `checkout`. Внутрипроцессное состояние, нет БД.

## Поток заказа

1. Клиент → `gateway` `POST /api/orders`.
2. `orders` валидирует items, тянет цены из `catalog`.
3. Считает сумму, вызывает `payments` `/charge` (карта по умолчанию `4242…4242`; карты, оканчивающиеся на `0002`, отклоняются).
4. При успехе — статус `paid`, отправка уведомления в `notifications` (`/notify`).
5. `orders` и `gateway` шлют структурированные события в `logger`.

Служебный трафик несёт `x-internal-token`; `POST /admin/reset` требует `x-admin-token`; webhook платежей проверяет `x-webhook-secret`.

## Noise

Статический Go-бинарь на `scratch` (~несколько MB вместо ~244 MB Node-образов). Каждые 0.8–4 с генерирует правдоподобное событие и пишет его и в stdout, и в logger. `NOISE_SEED` позволяет воспроизвести последовательность. Логи читаются через `docker logs` или `/api/logs?service=noise`.

## Деградация и сброс

- `MOCK_LATENCY_MS`, `MOCK_FAILURE_RATE` (0..1) включают искусственную задержку/случайные 503.
- `POST /admin/reset` (или `make reset`) очищает in-memory данные всех сервисов.

## Тесты

- `npm test` — только Node.
- `make test` — Node + Go.
- `make smoke` — нужен поднятый стек.

## Секреты и конфигурация

Секреты только в `.env` (mode 600), создаются через `make secrets`; `.env` в `.gitignore`. Переменные: `INTERNAL_TOKEN`, `ADMIN_TOKEN`, `PAYMENT_WEBHOOK_SECRET`, плюс `GATEWAY_PORT`, `MOCK_LATENCY_MS`, `MOCK_FAILURE_RATE`, `SEED_ORDERS`, `NOISE_MIN_MS`, `NOISE_MAX_MS`, `NOISE_SEED`.

## Как запустить

```bash
make up        # генерирует .env при необходимости, docker compose up -d --build
make smoke     # e2e через gateway
make ps
make logs
make down
```

Публичные URL: `http://localhost:18080/`, `/api/health`, `/api/products`, `/api/orders`, `/api/notifications`, `/inbox`, `/api/logs`.

## Структура

- `docker-compose.yml` — 7 сервисов на одной bridge-сети `checkout`.
- `Makefile` — `up/down/ps/logs/test/smoke/reset/clean/secrets`.
- `tests/smoke.sh` — e2e-проверка через gateway.
- `services/<name>/server.js` — Node-сервисы; `services/noise/main.go` — Go-генератор.

## Rules

- Read-only by default. Ask before any write or destructive command.
- Prefer the repository's existing scripts and Makefile targets over ad-hoc commands.
- Never print secrets; reference variables from the environment instead.
- Remote VPS commands go through `ssh_run_command` (admin@vps, workspace /home/admin/rig/examples/checkout-lab), never local `ssh` shell syntax.
