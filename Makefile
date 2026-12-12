# Rig — a single entry point for development.
# Run: make dev
# Skip an app: make dev SKIP=desktop
# List targets: make help

SHELL := /bin/sh
PNPM ?= pnpm
GO ?= go
SKIP ?=

.DEFAULT_GOAL := help

.PHONY: help install tools env dev nix-dev dev-api dev-agent dev-web dev-backoffice dev-desktop build typecheck test test-agent test-go ci docker-up docker-down

help: ## show the command list
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## install JS and Python dependencies
	$(PNPM) install
	uv sync --directory apps/agent

tools: ## build the Go tools into bin/ (needs Go 1.25+)
	@command -v $(GO) >/dev/null 2>&1 || { echo "$(GO) not found; install Go to build the workspace tools" >&2; exit 1; }
	@mkdir -p bin
	$(GO) -C tools build -trimpath -o ../bin/rig-list-directory ./fs-list
	$(GO) -C tools build -trimpath -o ../bin/rig-read-file ./fs-read
	$(GO) -C tools build -trimpath -o ../bin/rig-search-workspace ./fs-search
	$(GO) -C tools build -trimpath -o ../bin/rig-write-file ./fs-write
	$(GO) -C tools build -trimpath -o ../bin/rig-run-command ./exec-run
	$(GO) -C tools build -trimpath -o ../bin/rig-ssh-list-directory ./ssh-list
	$(GO) -C tools build -trimpath -o ../bin/rig-ssh-read-file ./ssh-read
	$(GO) -C tools build -trimpath -o ../bin/rig-ssh-search-workspace ./ssh-search
	$(GO) -C tools build -trimpath -o ../bin/rig-ssh-write-file ./ssh-write
	$(GO) -C tools build -trimpath -o ../bin/rig-ssh-run-command ./ssh-run
	$(GO) -C tools build -trimpath -o ../bin/rig-ssh-check ./ssh-check
	$(GO) -C tools build -trimpath -o ../bin/rig-infra-overview ./infra-overview
	$(GO) -C tools build -trimpath -o ../bin/rig-infra-resources ./infra-resources
	$(GO) -C tools build -trimpath -o ../bin/rig-infra-network ./infra-network
	$(GO) -C tools build -trimpath -o ../bin/rig-infra-ports ./infra-ports
	$(GO) -C tools build -trimpath -o ../bin/rig-infra-processes ./infra-processes
	$(GO) -C tools build -trimpath -o ../bin/rig-infra-services ./infra-services
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-overview ./docker-overview
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-containers ./docker-containers
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-inspect ./docker-inspect
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-logs ./docker-logs
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-stats ./docker-stats
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-images ./docker-images
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-networks ./docker-networks
	$(GO) -C tools build -trimpath -o ../bin/rig-docker-volumes ./docker-volumes

env: ## create .env from .env.example if .env does not exist yet
	@test -f .env || (cp .env.example .env && echo "created .env — fill in the secrets")

dev: ## run all apps: api, agent, backoffice, web, desktop
	@if [ -e /etc/NIXOS ] && [ -z "$$IN_NIX_SHELL" ] && [ -z "$$NO_NIX" ]; then \
		case ",$(SKIP)," in \
			*",desktop,"*) : ;; \
			*) echo "NixOS: restarting in nix-shell (Electron libraries), NO_NIX=1 disables"; \
			   exec nix-shell --run 'make dev SKIP="$(SKIP)"' ;; \
		esac; \
	fi
	SKIP="$(SKIP)" $(PNPM) dev:all

nix-dev: ## run everything in nix-shell if the auto-start did not work
	nix-shell --run 'make dev SKIP="$(SKIP)"'

dev-api: ## API only (http://localhost:8787)
	$(PNPM) dev:api

dev-agent: ## agent only (http://127.0.0.1:8788)
	$(PNPM) dev:agent

dev-web: ## user portal only (http://localhost:5175)
	$(PNPM) dev:web

dev-backoffice: ## admin only (http://localhost:5174/admin/)
	$(PNPM) dev:backoffice

dev-desktop: ## desktop app only (Electron)
	$(PNPM) dev

build: ## build all packages
	$(PNPM) build

typecheck: ## type-check
	$(PNPM) typecheck

test: ## run the TypeScript test suite
	$(PNPM) test

test-agent: ## run the Python agent tests
	uv run --directory apps/agent python -m unittest discover -s tests -v

test-go: ## run the Go tool tests
	$(GO) -C tools test ./...

ci: ## run everything CI runs locally
	$(MAKE) typecheck
	$(MAKE) test
	$(MAKE) test-go
	$(MAKE) test-agent
	$(MAKE) build

docker-up: ## start everything in Docker
	docker compose up --build

docker-down: ## stop the Docker stack
	docker compose down
