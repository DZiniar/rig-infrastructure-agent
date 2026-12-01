# Rig (demo2)

An Electron harness for working with infrastructure: projects, chat with an agent
and a single event protocol. Replaces the former Go/TUI `rig` project in this
directory.

The desktop already connects to the **live Python agent** over NDJSON, and without
a key or with the sidecar off it automatically falls back to the local mock.
Alongside it runs the API with auth and the whole service contour; transport, IPC
and the event stream are shared by the mock and the live runtime.

## What already works

- Electron window with an isolated renderer (context isolation, sandbox, preload).
- Project sidebar: health, environment, provider, region, last activity.
- Project creation through a dialog: pick the local folder, then onboard it in
  two steps. Rig scans for `agent.md`, `README.md`, `.env.example` and
  `.gitignore`, shows what is ready and creates missing files on request. The
  second step records how to run and reach the app and is required: the
  onboarding dialog cannot be skipped. Projects, threads, messages and runs are
  stored in the API's SQLite and survive an app restart.
- Streaming chat: `status → tool → text → usage`, cancellation mid-reply.
- Thread history: selecting a project loads saved messages and usage; every run
  and its events are written to the database.
- Live agent: main talks to `apps/agent` over HTTP/NDJSON, shows the model and
  the `LIVE` status, and falls back to the mock without a restart when the
  service is unavailable.
- Read-only workspace tools: `list_directory`, `read_file` and
  `search_workspace` call the Go binary `bin/rig-fs` bound to the project
  folder. They reject paths outside the root and secret files such as `.env`
  unless the project permissions allow external reads.
- Project permissions: the Permissions page edits
  `.rig/permissions.json` in the project folder. The read tool follows it:
  project reads and external reads (absolute paths outside the folder) are
  separate switches, applied on the next agent run.
- Markdown replies with tables and code, tool chips, token counter.
- A single event contract in `@rig/shared`, suitable for the Python sidecar.
- API (`apps/api`): Hono + Better Auth + SQLite, email/password, demo account,
  session, `/api/me`, `/api/config`, `/api/health`.
- Control plane in the API: projects, threads, messages, agent runs and run
  events; all data is scoped to the session user.
- Web portal (`apps/web`): a separate app for regular users —
  a public landing page with mock pricing for guests, sign-in and sign-up,
  welcome, projects, account data.
- Backoffice (`apps/backoffice`): a separate web UI for admins —
  users, sessions, sign-in providers, a sign-ups chart, CSV export and
  an action log. In production the API serves the built UI at `/admin`.
- Python service (`apps/agent`): FastAPI + LangGraph, NDJSON `/run` in the
  `ChatEvent` format, `/health` and protection by a shared token or loopback.
- Docker Compose: four independent services — `web`, `admin`, `api`, `agent`.
- Demo target project (`examples/checkout-lab`): six mocked services behind one
  gateway (catalog, orders, payments, notifications, logger), unit tests, a
  smoke test, generated demo secrets and an in-memory reset. It is designed to
  run with Docker Compose on a test server.

## Stack

| Task | Solution |
| --- | --- |
| Desktop | Electron 45 + electron-vite 6 |
| UI | React 19, TypeScript, Vite 8 |
| Styles | Tailwind CSS 4, shadcn/ui-style components |
| Primitives | Radix Dialog, `class-variance-authority`, `lucide-react` |
| Markdown | `react-markdown` + `remark-gfm` |
| Fonts | Inter Variable, JetBrains Mono Variable |
| Monorepo | pnpm workspaces |
| API | Hono + Better Auth + SQLite (`better-sqlite3`) |
| Web | React 19 + Vite, a separate app for users |
| Backoffice | React 19 + Vite, a separate app served by the API at `/admin` |
| Docker | separate nginx images for web and admin, node for the API, uv for the agent |
| Tools | Go binaries in `bin/`, JSON CLI, no third-party dependencies |
| Agent (now) | Python FastAPI + LangGraph with read-only workspace tools |

## Structure

```
demo2/
  apps/api/
    src/config.ts             port, secrets, demo access, agent URL
    src/db.ts                 SQLite: auth, projects, threads, runs
    src/auth.ts               better-auth, JWT, demo account, admin by email
    src/middleware/session.ts sessionMiddleware / requireSession / requireAdmin
    src/app.ts                /api/health, /api/config, /api/me, /api/auth/*
    src/admin-store.ts        analytics, lists, audit, CSV
    src/project-store.ts      projects, threads, messages, runs, run_event
    src/routes/admin.ts       /api/admin/* (admins only)
    src/routes/projects.ts    /api/projects, /api/threads, /api/runs
    src/schema.ts             Better Auth + admin + control plane migrations
    src/index.ts              schema, demo account and server start
  apps/backoffice/
    index.html                entry point of the separate admin app
    vite.config.ts            base /admin, dev proxy /api → 8787
    src/App.tsx               session, sign-in, sections
    src/components/           Login, Shell, StatCard, Pagination
    src/pages/                Overview, Users, Sessions, Audit
    src/lib/                  fetch hook, formatting
    src/styles.css            dark theme, tables, charts
    Dockerfile, nginx.conf    standalone admin service (port 80)
  apps/web/
    index.html                entry point of the user portal
    vite.config.ts            base /, dev proxy /api → 8787
    src/App.tsx               guest landing, session, sign-in, welcome
    src/pricing.ts            mock pricing for the landing page (no billing)
    src/components/           Landing, Login (sign-in and sign-up), Welcome
    src/styles.css            portal dark theme
    Dockerfile, nginx.conf    standalone user service
  apps/agent/
    pyproject.toml            FastAPI, LangGraph, OpenCode Go
    rig_agent/config.py       reads demo2/.env and apps/agent/.env
    rig_agent/agents.py       system prompt and project context block
    rig_agent/tools.py        read-only wrappers around bin/rig-fs
    rig_agent/graph.py        LangGraph graph with the tool node
    rig_agent/app.py          POST /run (NDJSON), GET /health, token
  tools/
    go.mod                    module for the Go tools (standard library only)
    fs/main.go                rig-fs: list, read, search inside one root
  bin/                        built tools (git-ignored, make tools)
  apps/desktop/
    electron.vite.config.ts   main / preload / renderer
    src/main/index.ts         window, IPC, agent run and run persistence
    src/main/api-client.ts    session, JWT token, projects, threads, runs
    src/main/project-setup.ts folder scan and context-file templates
    src/preload/index.ts      contextBridge → window.rig
    src/renderer/
      index.html
      src/App.tsx             projects, saved threads and the active run
      src/components/         Sidebar, ChatPanel, NewProjectDialog, OnboardingDialog, AccountDialog, LoginScreen, ui/*
      src/lib/                UI types, formatting, cn()
  packages/shared/
    src/types.ts              Project, Thread, AgentRun, ChatEvent, RigApi
    src/onboarding.ts         context files Rig checks and can create
    src/projects.ts           seed projects
    src/mock-agent.ts         mock agent event generator
  examples/checkout-lab/      mock microservice target for the infrastructure demo
    services/                 gateway, catalog, orders, payments, notifications, logger
    tests/smoke.sh            end-to-end check through the gateway
    scripts/gen-secrets.sh    generates a local .env, never committed
  shell.nix                   Electron GUI libraries for NixOS
  docker-compose.yml          web, admin, api and agent as separate services
```

## Running

```bash
pnpm install
uv sync --directory apps/agent
make tools             # build bin/rig-fs (Go 1.25+)
cp .env.example .env   # add OPENCODE_API_KEY if you need the live agent
pnpm dev          # electron-vite dev + renderer HMR
```

The API and the agent are separate processes:

```bash
pnpm dev:all        # everything at once: API, agent, admin, portal and desktop
pnpm dev:api        # Hono + Better Auth at http://localhost:8787
pnpm dev:agent      # FastAPI + LangGraph at http://127.0.0.1:8788
pnpm dev:web        # user portal at http://localhost:5175
pnpm dev:backoffice # admin at http://localhost:5174
```

`pnpm dev:all` runs everything in one terminal with log prefixes and stops all
processes on Ctrl+C. Unneeded apps can be skipped:
`SKIP="desktop" pnpm dev:all` or `SKIP="desktop,agent" pnpm dev:all`.

The same through the Makefile:

```bash
make dev                 # everything at once
make dev SKIP=desktop    # without Electron
make nix-dev             # force nix-shell
make help                # other commands
```

On NixOS `make dev` restarts itself in `nix-shell` when it needs to start the
desktop: Electron needs the libraries from `shell.nix`. Disable the automatic
restart with `NO_NIX=1 make dev`. If 5174/5175 are taken (for example, demo1 is
running), the script picks 5274/5275. At the end it prints the list of apps and
their actual addresses.

The first API start creates a demo account (`demo@rig.dev` / `rig-demo-2026`) and
the Better Auth tables. The schema can be applied manually: `pnpm auth:migrate`.
Without `OPENCODE_API_KEY` the agent answers on `/health`, but `/run` returns 503.

In dev the backoffice talks to the API through the Vite proxy. For production,
build the UI and open it from the same origin as the API:

```bash
pnpm build:backoffice   # apps/backoffice/dist
pnpm dev:api            # UI at http://localhost:8787/admin
```

Only emails from `ADMIN_EMAILS` can access `/admin` and `/api/admin/*`.

### Demo target project

`examples/checkout-lab` is a self-contained mock platform for trying the Rig
project view against something that looks real: six services, one gateway,
health checks, tokens, webhook verification and in-memory state. It is simply
meant to run on a test host. See its
[README](./examples/checkout-lab/README.md).

```bash
cd examples/checkout-lab
make up      # Docker Compose, generates .env with demo secrets
make smoke   # end-to-end check
make down
```

### Docker

The user portal and the admin are **separate services and separate containers**.
Each nginx container proxies `/api` to `api`, so the session cookie is
same-origin and CORS is not involved.

```bash
cp .env.example .env    # secret, demo access, ADMIN_EMAILS, agent key
docker compose up --build
```

| Service | URL | What it is |
| --- | --- | --- |
| `web` | http://localhost:8080 | regular user portal |
| `admin` | http://localhost:8081 | admin console |
| `api` | http://localhost:8787 | Hono + Better Auth + SQLite |
| `agent` | http://localhost:8788 | FastAPI + LangGraph |

SQLite lives in the `rig-data` volume. `ADMIN_URL=http://localhost:8081` tells the
portal the admin link; `APP_ORIGINS` must contain both public origins.
The default `BETTER_AUTH_SECRET` in compose is a demo value — replace it outside
a local environment.

On NixOS Electron cannot find the system GUI libraries, so run it through the
dev shell:

```bash
nix-shell --run 'pnpm dev'
```

Other commands:

```bash
pnpm build        # build main, preload and renderer into apps/desktop/out
pnpm start        # run the built app
pnpm typecheck    # tsc for shared, api, web, backoffice and desktop
```

## Where the mock is and where the live runtime is

The live path is enabled by default:

1. `apps/agent` accepts `POST /run` and streams NDJSON: `status`, `tool`,
   `text`, `done`, `error`.
2. `src/main/agent-client.ts` reads `demo2/.env`, checks `/health` and
   turns each NDJSON line into the same `ChatEvent`.
3. Main sends events to the renderer through `webContents.send`; the UI shows
   the model and the `LIVE` status.

If the agent is off or `OPENCODE_API_KEY` is not set, main switches to the mock
from `packages/shared/src/mock-agent.ts` before the first event. The renderer,
preload and UI do not change — `MOCK` is displayed.

## Workspace tools

The first real tools are read-only and live in `bin/`, one Go binary per tool.
`rig-fs` is bound to the project folder that the user picked during onboarding:

| Command | What it does |
| --- | --- |
| `rig-fs list --root DIR [--depth N] [--max N] [PATH]` | entries with type, size and mtime; skips `.git`, `node_modules`, `.venv` and build output |
| `rig-fs read --root DIR [--offset N] [--limit N] [--allow-workspace=BOOL] [--allow-external] PATH` | UTF-8 text in line ranges; external mode accepts absolute paths outside the root |
| `rig-fs search --root DIR [--glob GLOB] [--regex] QUERY [PATH]` | matching lines with path and line number |

The Python service wraps these commands as `list_directory`, `read_file` and
`search_workspace`, so the model sees normal LangGraph tools and the UI shows
the existing tool chips. Paths are relative to the root by default; absolute
paths, `..` escapes and symlinks leaving the root are rejected unless
`.rig/permissions.json` enables external reads. `list` and `search` always stay
inside the workspace. `.env`, private keys and certificate files are refused,
while `.env.example` stays readable.

## Project permissions

Permissions are a file in the project folder, not a database row:

```json
{
  "version": 1,
  "read": {
    "workspace": true,
    "external": false
  }
}
```

The desktop Permissions page reads `.rig/permissions.json`, creates it on
request and saves the switches back. Main reads the file before every agent run
and passes it to the Python service, so a change applies to the next message
without a restart. A missing file means the defaults above; a malformed file
also falls back to them, so a bad edit never grants external access. With
`read.workspace` off, listing and search disappear and `read_file` only accepts
absolute paths outside the project.

Build the tools with `make tools` (Go 1.25+). They are local-only: the Docker
agent has no access to a project folder from the host, so it runs without
workspace tools.

The API with auth is already running. There are no guest accounts: on startup the
desktop checks the session and, if there is none, immediately shows the sign-in
screen. Sign-in and sign-up use email/password, and there is a button for demo
credentials. The refresh cookie is encrypted by Electron `safeStorage` (OS
keychain) in `app.getPath('userData')`; data requests carry a 15-minute JWT that
the desktop refreshes through `/api/auth/token`. The account panel in the sidebar
shows the identity and role, and Sign out clears the session and returns to the
sign-in screen. The API rejects old anonymous sessions from previous builds.
Real tools (`terraform`, `kubectl`, AWS) are deliberately not added to this
skeleton.

## Control plane

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/projects` | the user's projects |
| `POST` | `/api/projects` | create a project and its first thread |
| `PATCH` | `/api/projects/:id` | folder, access notes, setup completion |
| `GET` | `/api/projects/:id/thread` | thread with messages and runs |
| `GET` | `/api/projects/:id/runs` | latest runs of the project |
| `POST` | `/api/threads/:id/runs` | create a run and a pair of messages |
| `PATCH` | `/api/runs/:id` | finalize the run, usage and events |

All routes require a session and filter data by its `user.id`. A run is created
before streaming, so the user message is not lost on a disconnect. Events
(`status`, `tool`, `text`, `done`, `error`) are saved to `run_event` in one
batch on completion.

If the API is unavailable, main works as before: it keeps projects and threads in
memory and streams the reply without writing to the database. On the next run
with a live API, data is taken from SQLite again.

## IPC

| Channel | Direction | Purpose |
| --- | --- | --- |
| `app:info` | invoke | name, version, platform, runtime mode |
| `projects:list` | invoke | project list from the API |
| `projects:create` | invoke | create a project in the API |
| `projects:pick-directory` | invoke | native folder picker for the project |
| `projects:inspect` | invoke | scan the folder for context files |
| `projects:create-file` | invoke | create one missing context file |
| `projects:update` | invoke | save folder, access notes or setup completion |
| `threads:get` | invoke | project thread with saved messages |
| `chat:send` | invoke | start a run; the reply arrives as events |
| `chat:cancel` | invoke | cancel by `runId` |
| `chat:event` | main → renderer | `{ runId, event: ChatEvent }` |

`ChatEvent` is a discriminated union: `status`, `tool`, `text`, `done`,
`error`. Both the mock and the live service return the same type.

## Web portal

`apps/web` is the regular user's entry point. A guest sees the public
landing page: a hero with a chat demo, how it works, features, pricing and
FAQ. Pricing is a placeholder in `src/pricing.ts` (Starter, Pro, Enterprise,
a monthly/yearly switch, a comparison table); there is no billing behind it yet.
Any action button leads to sign-in or sign-up: email/password sign-in, then
a welcome screen, a project list from `/api/projects`, the agent status and
account data. Admins additionally see a link to `ADMIN_URL`, but
the portal itself does not require admin rights.

In dev — `pnpm dev:web` (http://localhost:5175), in Docker — the separate `web`
service (http://localhost:8080). Both proxy `/api`, so the Better Auth session
works without CORS.

## Backoffice

A separate `apps/backoffice` app available only to admins. Sign-in uses the same
Better Auth session as the API; in dev it works through the proxy, in production
it is built into `apps/backoffice/dist` and served by the API at `/admin`.

| Section | What it shows |
| --- | --- |
| Overview | users, sign-ups over 14 days, active sessions, sign-in providers, agent status |
| Users | search by email/name, admin/verified flags, last activity, CSV export |
| Sessions | active and expired sessions, client, IP, expiry |
| Audit log | privileged actions, currently user export |

Endpoints (`requireAdmin`): `GET /api/admin/overview`, `/users`,
`/users/export`, `/sessions`, `/audit`. The export writes a record to `admin_audit`.

## Next

- Auto-start the sidecar from the desktop: spawn `uv run …` and reconnect if the
  agent came up after the window. For now the client uses HTTP and falls back to
  the mock.
- Social sign-in in the desktop (Google/GitHub) on top of the existing
  email/password and account panel.
- UI for multiple threads in a project: the database and API already support a
  thread list, the desktop currently shows the first one.
- Extend the backoffice: projects, agent runs, token spend, `ADMIN_EMAILS`
  management through the database instead of an environment variable.
- Approvals policy: tool risk, allow/deny, run log.
- More tools: read-only cloud, Terraform plan, Kubernetes.
- Packaging: `electron-builder`, icon, signing, sidecar auto-start.
