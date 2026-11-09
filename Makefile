# Rig — единая точка входа для разработки.
# Запуск: make dev
# Пропустить приложение: make dev SKIP=desktop
# Список целей: make help

SHELL := /bin/sh
PNPM ?= pnpm
SKIP ?=

.DEFAULT_GOAL := help

.PHONY: help install env dev nix-dev dev-api dev-agent dev-web dev-backoffice dev-desktop build typecheck docker-up docker-down

help: ## показать список команд
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## установить зависимости JS и Python
	$(PNPM) install
	uv sync --directory apps/agent

env: ## создать .env из .env.example, если .env ещё нет
	@test -f .env || (cp .env.example .env && echo "created .env — заполните секреты")

dev: ## запустить все приложения: api, agent, backoffice, web, desktop
	@if [ -e /etc/NIXOS ] && [ -z "$$IN_NIX_SHELL" ] && [ -z "$$NO_NIX" ]; then \
		case ",$(SKIP)," in \
			*",desktop,"*) : ;; \
			*) echo "NixOS: перезапуск в nix-shell (библиотеки Electron), NO_NIX=1 отключает"; \
			   exec nix-shell --run 'make dev SKIP="$(SKIP)"' ;; \
		esac; \
	fi
	SKIP="$(SKIP)" $(PNPM) dev:all

nix-dev: ## запустить всё в nix-shell, если не сработал автозапуск
	nix-shell --run 'make dev SKIP="$(SKIP)"'

dev-api: ## только API (http://localhost:8787)
	$(PNPM) dev:api

dev-agent: ## только агент (http://127.0.0.1:8788)
	$(PNPM) dev:agent

dev-web: ## только портал пользователей (http://localhost:5175)
	$(PNPM) dev:web

dev-backoffice: ## только админка (http://localhost:5174/admin/)
	$(PNPM) dev:backoffice

dev-desktop: ## только десктоп-приложение (Electron)
	$(PNPM) dev

build: ## собрать все пакеты
	$(PNPM) build

typecheck: ## проверить типы
	$(PNPM) typecheck

docker-up: ## поднять всё в Docker
	docker compose up --build

docker-down: ## остановить Docker-стек
	docker compose down
