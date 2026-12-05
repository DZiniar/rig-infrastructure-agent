#!/usr/bin/env bash
# Deploy the checked-out revision on this host.
#
# The CD workflow fetches and resets the checkout before calling this script.
# Run it by hand from any checkout whose origin is the deployment repository.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "deploy: .env is missing in $(pwd)" >&2
  echo "deploy: copy .env.example and fill in the secrets first" >&2
  exit 1
fi

# A 2 GB host cannot build four images at once; keep one build at a time.
export COMPOSE_PARALLEL_LIMIT="${COMPOSE_PARALLEL_LIMIT:-1}"

echo "deploy: building images for $(git rev-parse --short HEAD)"
docker compose build
docker compose up -d --remove-orphans

health() {
  local service="$1"
  docker compose ps -q "$service" |
    xargs -r docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}'
}

echo "deploy: waiting for services to become healthy"
for _ in $(seq 1 60); do
  if [ "$(health api)" = healthy ] &&
    [ "$(health web)" = healthy ] &&
    [ "$(health admin)" = healthy ] &&
    [ "$(health agent)" = running ]; then
    break
  fi
  sleep 2
done

failed=0
for service in api web admin agent; do
  state="$(health "$service")"
  echo "deploy: $service -> $state"
  case "$service:$state" in
    api:healthy | web:healthy | admin:healthy | agent:running) ;;
    *) failed=1 ;;
  esac
done

if [ "$failed" -ne 0 ]; then
  echo "deploy: services did not become healthy" >&2
  docker compose ps >&2
  exit 1
fi

# The API is the only path to the agent, so this also proves the proxy works.
if ! docker compose exec -T api node -e \
  "fetch('http://agent:8788/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"; then
  echo "deploy: the API cannot reach the agent service" >&2
  exit 1
fi

echo "deploy: $(git rev-parse --short HEAD) is live"
