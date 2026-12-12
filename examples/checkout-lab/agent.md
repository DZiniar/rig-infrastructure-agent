# checkout-lab

Тестовая mock-площадка интернет-магазина для демонстрации Rig: фронтенд, публичный gateway и шесть внутренних сервисов с настоящей цепочкой вызовов. Без БД и внешних провайдеров: всё хранится в памяти процессов и сбрасывается при рестарте.

## Что нужно знать агенту

- Environment: development
- Platform: Local · kind-rig-dev
- Workspace: /home/sonya/Projects/workfinding/demo2/examples/checkout-lab
- Remote mirror: admin@vps, /home/admin/rig/examples/checkout-lab

## Цепочка запросов

```
браузер (storefront)
  │
  ▼
gateway :8080
  ├── catalog :8084 ◄──────────── orders
  ├── orders :8081 ──► payments :8082 ──► notifications :8083
  │                └──► notifications :8083
  └── logger :8085 ◄── gateway, orders, payments, notifications, activity

activity :8090  симулятор покупателя ──► catalog, orders, logger
```

Фронтенд отдаёт сам gateway из `services/gateway/public/`. Только `gateway` публикуется на хост (`GATEWAY_PORT`, по умолчанию `18080`); остальные доступны только внутри bridge-сети `checkout`. Внутрипроцессное состояние, нет БД.

## Сервисы

| Сервис | Порт | Роль |
|---|---|---|
| `gateway` | 8080 | storefront, публичный API, агрегация health, admin reset |
| `catalog` | 8084 | список товаров и цены |
| `orders` | 8081 | оркестрация заказа, in-memory хранилище |
| `payments` | 8082 | списания, declined-карта, чек через notifications, webhook |
| `notifications` | 8083 | захват email/SMS, HTML-inbox |
| `logger` | 8085 | bounded-буфер структурированных логов (до 500) |
| `activity` | 8090 | симулятор покупателя: один реальный заказ в минуту |

## Поток заказа

1. Браузер → `gateway` `POST /api/orders`.
2. `orders` валидирует items, тянет цены из `catalog`.
3. Считает сумму, вызывает `payments` `/charge` (карта по умолчанию `4242…4242`; карты, оканчивающиеся на `0002`, отклоняются).
4. `payments` при успехе отправляет чек в `notifications` и пишет событие в `logger`.
5. `orders` при успехе отправляет подтверждение в `notifications` и пишет заказ в `logger`; `notifications` логирует каждое сообщение.

Служебный трафик несёт `x-internal-token`; `POST /admin/reset` требует `x-admin-token`; webhook платежей проверяет `x-webhook-secret`.

## Симулятор Activity

Статический Go-бинарь на `scratch`. Через `ACTIVITY_START_MS` (3 с) после старта и далее каждые `ACTIVITY_INTERVAL_MS` (60 с) выбирает покупателя и корзину из `catalog`, оформляет настоящий заказ через `orders` и пишет одну строку лога. Каждый восьмой заказ использует declined-карту. Заказы видны в storefront, `/api/orders` и inbox; цепочка даёт несколько логов: `activity`, `orders`, `payments`, `notifications`.

```bash
docker logs -f checkout-lab-activity-1
curl -sS 'http://localhost:18080/api/logs?service=activity&limit=5'
```

`ACTIVITY_SEED` (не 0) воспроизводит последовательность.

## Деградация и сброс

- `MOCK_LATENCY_MS`, `MOCK_FAILURE_RATE` (0..1) включают искусственную задержку/случайные 503.
- `POST /admin/reset` (или `make reset`) очищает in-memory данные всех сервисов.

## Тесты

- `npm test` — только Node.
- `make test` — Node + Go (activity).
- `make smoke` — нужен поднятый стек; проверяет storefront, заказ, declined-карту, цепочку логов orders → payments → notifications и заказ от activity.

## Секреты и конфигурация

Секреты только в `.env` (mode 600), создаются через `make secrets`; `.env` в `.gitignore`. Переменные: `INTERNAL_TOKEN`, `ADMIN_TOKEN`, `PAYMENT_WEBHOOK_SECRET`, плюс `GATEWAY_PORT`, `MOCK_LATENCY_MS`, `MOCK_FAILURE_RATE`, `SEED_ORDERS`, `ACTIVITY_INTERVAL_MS`, `ACTIVITY_START_MS`, `ACTIVITY_SEED`.

## Как запустить

```bash
make up        # генерирует .env при необходимости, docker compose up -d --build
make smoke     # e2e через gateway
make ps
make logs
make down
```

## Структура

- `docker-compose.yml` — gateway, catalog, orders, payments, notifications, logger и activity на одной bridge-сети `checkout`.
- `Makefile` — `up/down/ps/logs/test/smoke/reset/clean/secrets`.
- `tests/smoke.sh` — e2e-проверка через gateway.
- `services/gateway/public/` — storefront (HTML/CSS/JS без сборки).
- `services/<name>/server.js` — Node-сервисы; `services/activity/main.go` — Go-симулятор покупателя.

## Rules

- Read-only by default. Ask before any write or destructive command.
- Prefer the repository's existing scripts and Makefile targets over ad-hoc commands.
- Never print secrets; reference variables from the environment instead.
