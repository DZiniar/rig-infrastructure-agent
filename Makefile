# Rig frontends — one entry point for development.
# Run: make dev
# Skip an app: make dev SKIP=desktop
# List targets: make help

SHELL := /bin/sh
PNPM ?= pnpm
GO ?= go
SKIP ?=

.DEFAULT_GOAL := help

.PHONY: help install tools tools-test env dev nix-dev dev-web dev-backoffice dev-desktop build typecheck docker-up docker-down

help: ## show the command list
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## install JS dependencies
	$(PNPM) install

tools: ## build the Go workspace tools into bin/ (needs Go 1.25+)
	@command -v $(GO) >/dev/null 2>&1 || { echo "$(GO) not found; install Go to build the workspace tools" >&2; exit 1; }
	@mkdir -p bin
	$(GO) -C tools build -trimpath -o ../bin/rig-fs ./fs

tools-test: ## run the Go tool tests
	$(GO) -C tools test ./...

env: ## create .env from .env.example if .env does not exist yet
	@test -f .env || (cp .env.example .env && echo "created .env — point it at the API")

dev: ## run web, backoffice and desktop
	@if [ -e /etc/NIXOS ] && [ -z "$$IN_NIX_SHELL" ] && [ -z "$$NO_NIX" ]; then \
		case ",$(SKIP)," in \
			*",desktop,"*) : ;; \
			*) echo "NixOS: restarting in nix-shell (Electron libraries), NO_NIX=1 disables"; \
			   exec nix-shell --run 'make dev SKIP="$(SKIP)"' ;; \
		esac; \
	fi
	SKIP="$(SKIP)" $(PNPM) dev

nix-dev: ## run everything in nix-shell if the auto-start did not work
	nix-shell --run 'make dev SKIP="$(SKIP)"'

dev-web: ## user portal only (http://localhost:5175)
	$(PNPM) dev:web

dev-backoffice: ## admin only (http://localhost:5174/admin/)
	$(PNPM) dev:backoffice

dev-desktop: ## desktop app only (Electron)
	$(PNPM) dev:desktop

build: ## build all packages
	$(PNPM) build

typecheck: ## type-check
	$(PNPM) typecheck

docker-up: ## start web and admin in Docker (joins the `rig` network)
	docker compose up --build

docker-down: ## stop the Docker stack
	docker compose down
