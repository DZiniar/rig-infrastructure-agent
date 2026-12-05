# Rig

An infrastructure harness: a desktop app where the user opens a project (folder,
environment, provider, region), talks to an agent that sees the project context,
and approves the tools it runs. Around the desktop sit two web apps — a public
landing with user portal and an admin backoffice.

This repository is the **client side** of Rig: the desktop app, the web portal,
the backoffice and the shared protocol package. It is the part that is safe to
ship on its own — no inference keys, no database, no server secrets. The API and
the agent service that the clients talk to are described below and run on the
same host (the box); their source is not in this repository.

## Repository scope

| Here | Not here |
| --- | --- |
| `apps/desktop` — Electron app | `apps/api` — Hono + Better Auth + SQLite |
| `apps/web` — landing and user portal | `apps/agent` — FastAPI + LangGraph |
| `apps/backoffice` — admin console | `examples/checkout-lab` — mock target stack |
| `packages/shared` — types, events, helpers | |
| `tools/` — Go read-only workspace tools | |
| Docker files for the two frontends | model keys, `.env`, SQLite data |

The clients degrade gracefully when the server side is absent: the portal and
backoffice show their offline states, and the desktop keeps projects in memory
and answers from the built-in mock agent.

## What the apps do

**Desktop** — project sidebar (health, environment, provider, region, last
activity), project creation through a native folder picker followed by mandatory
two-step onboarding (context files, then the access notes the agent receives),
streaming chat with `status → tool → text → usage` events, cancellation, token
usage, thread history, account panel with a real Better Auth session, project
permissions page and read-only workspace tools. The renderer is sandboxed with
context isolation; everything system-level lives in the main process behind a
typed preload bridge.

**Web portal** — public landing (hero with a chat demo, how it works, features,
mock pricing, FAQ), email/password sign-in and sign-up, welcome screen, the
user's projects and account data. Pricing is a placeholder in
`apps/web/src/pricing.ts`; there is no billing behind it. Admins additionally see
a link to the backoffice.

**Backoffice** — admins only: overview with sign-ups over 14 days and active
sessions, user search with CSV export, session list with client/IP/expiry, and an
audit log of privileged actions.

**Shared** — the `ChatEvent` union (`status`, `tool`, `text`, `done`, `error`),
project and onboarding types, and the mock agent used when the live service is
not reachable. Both the mock and the Python service produce the same events, so
swapping producers never touches the renderer.

## How the whole system runs on the box

The box runs four services on one Docker network named `rig` plus a named volume
for the database:

```
                     ┌──────────────────────── the box ───────────────────────┐
  browser ──443──▶   │  reverse proxy (host)                                  │
                     │      ├── :8080  web       nginx + React build          │
                     │      └── :8081  admin     nginx + React build          │
                     │              │ /api                                   │
                     │              ▼                                         │
                     │         :8787  api       Hono + Better Auth            │
                     │              │            SQLite → volume rig-data     │
                     │              ▼                                         │
                     │         :8788  agent     FastAPI + LangGraph           │
                     └────────────────────────────────────────────────────────┘

  desktop ──HTTPS──▶ api (auth, projects, threads, runs)
     └──────HTTP────▶ agent (streaming runs, NDJSON)
```

| Service | Port | Image | Role |
| --- | --- | --- | --- |
| `web` | 8080 → 80 | nginx + `apps/web` build | landing and user portal |
| `admin` | 8081 → 80 | nginx + `apps/backoffice` build | admin console |
| `api` | 8787 | node + `apps/api` | auth, sessions, control plane |
| `agent` | 8788 | uv + `apps/agent` | LangGraph runtime, NDJSON `/run` |

Only `web` and `admin` are reachable from outside, through the host reverse
proxy. `api` and `agent` stay on the internal `rig` network; the desktop reaches
the API through the same proxy. Each nginx container proxies `/api` to
`http://api:8787`, so the session cookie is same-origin and CORS is not
involved. The frontend images in this repository join the existing `rig`
network, they do not create it and they do not start the API.

Health: `GET /healthz` on both frontends, `GET /api/health` on the API,
`GET /health` on the agent.

### Requests in practice

1. A browser loads `web` or `admin`; static files come from nginx.
2. Auth calls go to `/api/auth/*`, proxied to the API. Better Auth issues the
   session; data requests use a 15-minute JWT from `/api/auth/token`.
3. The desktop signs in over HTTPS, keeps the refresh cookie encrypted by the OS
   keychain (Electron `safeStorage`, in `userData/api-session.json`) and calls
   the control plane with the short-lived token.
4. A chat run goes desktop main → agent `POST /run`; the agent streams NDJSON
   lines that are re-emitted as `ChatEvent` to the renderer.
5. Runs and events are written by the API: the run row is created before
   streaming, events are saved in one batch when it finishes, so a disconnect
   does not lose the user message.

No guest accounts: the desktop checks the session and shows sign-in when there is
none. Sign-in and sign-up are email/password; the API rejects old anonymous
sessions.

### Data

The API owns everything persistent: Better Auth tables, projects, threads,
messages, runs, run events and the admin audit log, all in one SQLite file in the
`rig-data` volume (`AUTH_DB_PATH=/data/auth.db` in the container). Every row is
scoped by `user_id`. The desktop is stateless apart from its encrypted session
cookie; if the API is down it keeps projects in memory and streams from the mock.

Project context lives next to the user's project folder, not in the database:
`.rig/permissions.json` holds the read permissions, and onboarding writes
`agent.md`, `README.md`, `.env.example` and `.gitignore` when the user asks for
them. The server-side agent receives the folder root, the access notes and the
permissions file path for each run.

### Server-side environment

These are read by the API and agent containers (kept outside this repository, in
the box's `.env`):

| Variable | Used by | Meaning |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | api | token signing; generate with `openssl rand -base64 32` |
| `BETTER_AUTH_URL` | api | public API origin |
| `APP_ORIGINS` | api | allowed browser origins (web and admin) |
| `ADMIN_URL` | web | absolute link to the backoffice |
| `ADMIN_EMAILS` | api | comma-separated emails with admin access |
| `AUTH_DB_PATH` | api | SQLite path, `/data/auth.db` in the container |
| `DEMO_ACCESS`, `DEMO_EMAIL`, `DEMO_PASSWORD` | api | shared demo account; off in production |
| `OPENCODE_API_KEY`, `OPENCODE_BASE_URL`, `OPENCODE_ORG_ID`, `AGENT_MODEL` | agent | inference |
| `AGENT_SERVICE_URL`, `AGENT_SERVICE_TOKEN` | api, desktop | agent endpoint and shared secret |
| `GOOGLE_CLIENT_ID/SECRET`, `GITHUB_CLIENT_ID/SECRET` | api | optional social sign-in |

This repository's `.env.example` only covers what the clients need
(`RIG_API_URL`, `AGENT_SERVICE_URL`, `AGENT_SERVICE_TOKEN`, timeouts). Never put
`OPENCODE_API_KEY` or `BETTER_AUTH_SECRET` in a client build.

## Backend principles

The server side is small on purpose. It is built around a few rules that keep
the clients dumb and the data safe.

**One writer, one source of truth.** The API is the only service that writes to
storage. Sessions, users, projects, threads, messages, runs and run events all
live in one SQLite database (`better-sqlite3`) with explicit migrations; the
agent service keeps no state between runs. Anything the desktop shows after a
restart comes from the API, not from files in the app.

**Rows are owned by a user.** Every project, thread, run and message carries
`user_id` from the session; queries filter by it, so a guessed id from another
account returns nothing. The admin routes are the exception and are gated
separately by `ADMIN_EMAILS`, with every privileged action written to
`admin_audit`.

**Persist first, stream second, finalize last.** `POST /api/threads/:id/runs`
creates the user message and a `running` run before the agent is called, so a
dropped connection cannot lose the prompt. Events are collected while streaming
and written as one batch with the final status and token usage in
`PATCH /api/runs/:id`. A run is therefore always either absent, `running`, or
finished with its full event log — never half-written.

**The protocol is the contract.** The agent returns `status`, `tool`, `text`,
`done`, `error` over NDJSON; the API stores the same shape and the desktop
renderer consumes the same `ChatEvent` union from `packages/shared`. Replacing
the model, the runtime or the mock does not touch the UI or the database schema.
Unknown event types are ignored rather than fatal.

**The agent is stateless and tool-driven.** LangGraph runs one request at a
time, receives the project root, the access notes and the permissions file, and
calls tools as executables with a small JSON CLI (`list`, `read`, `search`).
Tools enforce their own boundaries: paths must stay inside the workspace unless
`.rig/permissions.json` allows external reads, symlink escapes are rejected, and
`.env`, private keys and certificates are refused. Adding a tool means adding a
binary, not changing the event protocol.

**Secrets stay server-side.** Model keys, the auth secret and the agent token
exist only in the box's environment and in the API/agent containers. Clients
never receive them: the desktop gets a 15-minute JWT and an encrypted refresh
cookie, and a built frontend contains no runtime configuration at all. The agent
accepts calls only with `x-agent-token` or from loopback; the API is not
published outside the Docker network.

**Auth is a real session, not a demo flag.** Better Auth email/password with a
server-side session, refresh and access tokens, and no anonymous plugin. Old
anonymous sessions are rejected. The shared demo account is created only when
`DEMO_ACCESS` is on, which is meant for local and staging, not production.

**Same-origin by construction.** Each frontend container proxies `/api` to the
API, so cookies do not need CORS, `SameSite` works as intended and the API can
stay on the internal network. The only published ports are the two web
frontends.

**Independent services, simple operations.** Four containers on one Docker
network, one named volume, health endpoints on every service, `restart:
unless-stopped`, configuration through environment variables. Losing the agent
degrades the desktop to the mock instead of breaking the app; losing the API
degrades it to in-memory projects. There is no message broker or cache to
operate, because at this scale SQLite plus HTTP is the whole system.

## Local development

```sh
pnpm install
cp .env.example .env      # point RIG_API_URL / AGENT_SERVICE_URL at the API
pnpm dev                  # web + backoffice + desktop
pnpm dev:web              # portal at http://localhost:5175
pnpm dev:backoffice       # admin at http://localhost:5174/admin/
pnpm build                # production builds into apps/*/dist and apps/desktop/out
pnpm typecheck
```

Node 20+, pnpm 10. On NixOS, `shell.nix` provides the Electron libraries:
`nix-shell --run 'pnpm dev'`.

The Vite servers proxy `/api` to `http://localhost:8787`, so a local API can be
reached without CORS. Ports can be changed in the app's `vite.config.ts`.

## Building and shipping the frontends

```sh
docker network create rig     # once per box
docker compose up --build     # web :8080, admin :8081
```

Each image installs the workspace with a filtered `pnpm install`, builds the app
and copies `dist` into nginx. `apps/backoffice` is built with `VITE_BASE=/` for
standalone serving; without Docker it is served by the API at `/admin`.

The desktop is not containerised: `pnpm build`, then package
`apps/desktop/out` with electron-builder (planned). It needs the API over HTTPS
and, for live runs, the agent endpoint and token in its environment.

## Workspace tools

The agent's read-only tools are Go binaries in `bin/`, built from `tools/`
(standard library only, one binary per tool). They are shipped here because
they are as safe as the clients: no keys, no network, no writes.

```sh
make tools       # build bin/rig-fs (Go 1.25+)
make tools-test  # go test ./...
```

| Command | What it does |
| --- | --- |
| `rig-fs list --root DIR [--depth N] [--max N] [PATH]` | entries with type, size and mtime; skips `.git`, `node_modules`, `.venv` and build output |
| `rig-fs read --root DIR [--offset N] [--limit N] [--allow-workspace=BOOL] [--allow-external] PATH` | UTF-8 text in line ranges; external mode accepts absolute paths outside the root |
| `rig-fs search --root DIR [--glob GLOB] [--regex] QUERY [PATH]` | matching lines with path and line number |

Paths are relative to the root by default; absolute paths, `..` escapes and
symlinks leaving the root are rejected unless `.rig/permissions.json` enables
external reads. `list` and `search` always stay inside the workspace. `.env`,
private keys and certificate files are refused, while `.env.example` stays
readable.

The agent service wraps each command as a LangGraph tool (`list_directory`,
`read_file`, `search_workspace`), so the model sees normal tools and the UI
shows the existing tool chips. A new tool is a new binary plus a thin Python
wrapper — the event protocol and the renderer do not change.

## Design

Both web apps follow the same token set (CSS variables, Tailwind 4): Linear-like
neutrals, cyan accent `#5de3ff`, amber warning, coral danger; Inter and JetBrains
Mono; light and dark from one set via `light-dark()`, system default, switchable
in the portal and desktop sidebars (`localStorage: rig-theme`). See
[DESIGN.md](./DESIGN.md). The desktop keeps its own copy of the tokens, so it
looks identical offline.

## Rules

See [CONTRIBUTING.md](./CONTRIBUTING.md):

- Conventional Commits, one meaningful unit per commit.
- No secrets, `node_modules`, build output or binaries in git.
- Only commits authored and signed by **D. Ziniar (DZiniar)** are accepted.

## Status

Working: desktop with projects, onboarding, streaming chat and mock fallback;
portal with landing, auth and projects; backoffice with users, sessions, audit
and CSV; Docker images for both frontends.

Next: auto-start the agent sidecar from the desktop, social sign-in in the
desktop, multiple threads per project, approvals for tool risk
(`read`/`write`/`destructive`), packaging and signing the desktop build.
