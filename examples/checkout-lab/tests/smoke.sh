#!/usr/bin/env bash
# End-to-end smoke test against a running checkout-lab stack.
#
# Usage:
#   make up
#   make smoke
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [[ -f "$ROOT/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/.env"
  set +a
fi

BASE_URL="${GATEWAY_URL:-http://127.0.0.1:${GATEWAY_PORT:-18080}}"
ADMIN_TOKEN="${ADMIN_TOKEN:-dev-admin-token}"

pass() { printf '  ok  %s\n' "$1"; }
fail() { printf ' fail  %s\n' "$1" >&2; exit 1; }

request() {
  curl --silent --show-error --fail --max-time 10 "$@"
}

printf 'checkout-lab smoke test against %s\n' "$BASE_URL"

for _ in $(seq 1 30); do
  if request "$BASE_URL/healthz" >/dev/null 2>&1; then break; fi
  sleep 1
done

health="$(request "$BASE_URL/api/health")"
case "$health" in
  *'"status":"ok"'*) pass 'gateway aggregates all services' ;;
  *) fail "health check returned: $health" ;;
esac

storefront="$(request "$BASE_URL/")"
case "$storefront" in
  *'Rig Shop'*) pass 'storefront is served by the gateway' ;;
  *) fail "storefront was not served: $storefront" ;;
esac

order="$(
  request -X POST "$BASE_URL/api/orders" \
    -H 'content-type: application/json' \
    -d '{"customer":"demo@example.test","items":[{"sku":"SKU-MUG","qty":2}]}'
)"
case "$order" in
  *'"status":"paid"'*) pass 'order was paid' ;;
  *) fail "order was not paid: $order" ;;
esac

declined="$(
  request -X POST "$BASE_URL/api/orders" \
    -H 'content-type: application/json' \
    -d '{"customer":"demo@example.test","items":[{"sku":"SKU-MUG","qty":1}],"card":"4000 0000 0000 0002"}'
)"
case "$declined" in
  *'"status":"payment_failed"'*) pass 'declined test card is handled' ;;
  *) fail "declined card produced: $declined" ;;
esac

messages="$(request "$BASE_URL/api/notifications")"
case "$messages" in
  *'demo@example.test'*) pass 'notification was captured' ;;
  *) fail "no notification found: $messages" ;;
esac

logs="$(request "$BASE_URL/api/logs?service=orders&limit=10")"
case "$logs" in
  *'demo@example.test ordered'*) pass 'logger received order events' ;;
  *) fail "no order logs found: $logs" ;;
esac

payment_logs="$(request "$BASE_URL/api/logs?service=payments&limit=10")"
case "$payment_logs" in
  *'charged'*) pass 'orders called payments, which logged the charge' ;;
  *) fail "no payment logs found: $payment_logs" ;;
esac

notification_logs="$(request "$BASE_URL/api/logs?service=notifications&limit=10")"
case "$notification_logs" in
  *'notification sent'*) pass 'payments called notifications, which logged the message' ;;
  *) fail "no notification logs found: $notification_logs" ;;
esac

activity=""
for _ in $(seq 1 40); do
  activity="$(request "$BASE_URL/api/logs?service=activity&limit=1")"
  case "$activity" in *'"service":"activity"'*) break ;; esac
  sleep 1
done
case "$activity" in
  *'"service":"activity"'*) pass 'the simulated shopper placed an order' ;;
  *) fail "no activity logs found: $activity" ;;
esac

request -X POST "$BASE_URL/admin/reset" -H "x-admin-token: $ADMIN_TOKEN" >/dev/null
pass 'admin reset worked'

printf 'smoke test passed\n'
