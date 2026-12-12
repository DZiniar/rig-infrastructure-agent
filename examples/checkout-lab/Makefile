SHELL := $(shell command -v bash || echo /bin/sh)

.PHONY: help secrets test up down ps logs smoke reset clean

help: ## show the command list
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

secrets: ## create .env with random demo secrets if it does not exist
	./scripts/gen-secrets.sh

test: ## run unit tests (no Docker needed)
	npm test
	cd services/activity && go test ./...

up: secrets ## build and start the stack
	docker compose up -d --build --remove-orphans

down: ## stop the stack
	docker compose down

ps: ## show container status
	docker compose ps

logs: ## follow all service logs
	docker compose logs -f --tail=100

smoke: ## run the end-to-end smoke test against the running stack
	./tests/smoke.sh

reset: ## reset all in-memory data through the gateway
	@set -a; [[ -f .env ]] && . ./.env; set +a; \
	curl -fsS -X POST "http://127.0.0.1:$${GATEWAY_PORT:-18080}/admin/reset" \
	  -H "x-admin-token: $${ADMIN_TOKEN:-dev-admin-token}" >/dev/null; \
	echo "reset complete"

clean: ## stop the stack and remove local volumes and build cache
	docker compose down -v --remove-orphans
