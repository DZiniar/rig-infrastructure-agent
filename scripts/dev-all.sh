#!/usr/bin/env bash
# Start every Rig app in one terminal: API, agent, backoffice, web portal and desktop.
#
# Usage:
#   pnpm dev:all                 # everything
#   SKIP="desktop" pnpm dev:all  # everything except the Electron app
#   SKIP="desktop,agent" pnpm dev:all
#
# Ctrl+C stops all started processes.

set -euo pipefail

cd "$(dirname "$0")/.."

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm not found. Install it: https://pnpm.io/installation" >&2
  exit 1
fi

if [ ! -f .env ]; then
  echo "warning: .env is missing. Copy .env.example to .env and fill the secrets." >&2
fi

SKIP="${SKIP:-}"
skip_service() {
  case ",${SKIP}," in
    *",$1,"*) return 0 ;;
    *) return 1 ;;
  esac
}

port_in_use() {
  ss -ltn "sport = :$1" 2>/dev/null | awk 'NR > 1 { found = 1 } END { exit !found }'
}

# Keep the preferred port when it is free. If another project (demo1, for
# example) already owns it, fall back to preferred+100 instead of fighting for
# it or dying on --strictPort.
find_free_port() {
  local preferred="$1" candidate="$1"
  if ! port_in_use "$candidate"; then
    echo "$candidate"
    return 0
  fi
  candidate=$((preferred + 100))
  while port_in_use "$candidate"; do
    candidate=$((candidate + 1))
  done
  echo "$candidate"
}

# name|command|preferred port|url|color
services=(
  "api|pnpm --filter @rig/api dev|8787|http://localhost:8787|32"
  "agent|pnpm dev:agent|8788|http://127.0.0.1:8788|35"
  "backoffice|pnpm --filter @rig/backoffice exec vite --port {port} --strictPort|5174|http://localhost:{port}/admin/|33"
  "web|pnpm --filter @rig/web exec vite --port {port} --strictPort|5175|http://localhost:{port}|36"
  "desktop|pnpm dev||Electron window|34"
)

pids=()
started_names=()
started_urls=()

print_summary() {
  local title="$1" index=0
  echo ""
  echo "$title"
  for entry in "${services[@]}"; do
    IFS='|' read -r name cmd preferred_port url color <<<"$entry"
    if skip_service "$name"; then
      continue
    fi
    if [ "$index" -lt ${#started_names[@]} ]; then
      printf '  %-11s %s\n' "${started_names[$index]}" "${started_urls[$index]}"
    fi
    index=$((index + 1))
  done
}

cleanup() {
  trap - INT TERM EXIT
  if [ ${#pids[@]} -eq 0 ]; then
    return 0
  fi
  echo ""
  echo "stopping all apps..."
  for pid in "${pids[@]}"; do
    kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  echo "all apps stopped."
  print_summary "apps were running on:"
}

trap cleanup INT TERM EXIT

start_service() {
  local name="$1" cmd="$2" color="$3"
  local prefix
  prefix=$(printf '\033[%sm[%s]\033[0m' "$color" "$name")
  # setsid puts each app in its own process group so cleanup stops child watchers too.
  setsid bash -c "$cmd" > >(sed -u "s/^/$prefix /") 2>&1 &
  pids+=("$!")
}

# Fail before starting anything if the desktop app cannot launch here.
if ! skip_service "desktop"; then
  if ! apps/desktop/node_modules/.bin/electron --version >/dev/null 2>&1; then
    echo "Electron cannot start in this environment (missing system libraries)." >&2
    echo "On NixOS run 'make nix-dev' or 'nix-shell --run \"make dev\"', else use SKIP=desktop." >&2
    exit 1
  fi
fi

for entry in "${services[@]}"; do
  IFS='|' read -r name cmd preferred_port url color <<<"$entry"
  if skip_service "$name"; then
    echo "[$name] skipped (SKIP=$SKIP)"
    continue
  fi

  if [ -n "$preferred_port" ]; then
    port=$(find_free_port "$preferred_port")
    if [ "$port" != "$preferred_port" ]; then
      echo "[$name] port $preferred_port is busy, using $port"
    fi
    cmd="${cmd//\{port\}/$port}"
    url="${url//\{port\}/$port}"
  fi

  start_service "$name" "$cmd" "$color"
  started_names+=("$name")
  started_urls+=("$url")
  echo "[$name] starting: $cmd"
done

if [ ${#pids[@]} -eq 0 ]; then
  echo "nothing to start: every app is in SKIP=$SKIP" >&2
  exit 1
fi

print_summary "apps are running:"
echo ""
echo "press Ctrl+C to stop everything."
echo ""

# Exit as soon as any app dies, so a broken app does not hide behind healthy ones.
set +e
wait -n
status=$?
set -e
if [ "$status" -eq 130 ] || [ "$status" -eq 143 ]; then
  exit 0
fi
echo ""
echo "an app exited (status $status); stopping the rest..." >&2
exit "$status"
