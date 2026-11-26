# demo2 — Rig

Second project in the working folder: a desktop harness for infrastructure. The
user opens a project (environment, provider, region) and talks to an agent that
sees the project context, calls tools and asks for confirmation before changes.
The reference point is t3code, but the focus is infrastructure, not code
editing.

The former `rig` was Go/TUI; this directory was replaced with an Electron app.
The name and the idea are kept, the stack is new.

## State

Skeleton with a live agent. The Electron window works, along with projects,
project creation, streaming chat, tool events, cancellation and usage. Desktop
talks to `apps/agent` (FastAPI + LangGraph) over HTTP/NDJSON, shows the model and
the `LIVE` status; if no key is set or the service is off, it falls back to a
deterministic mock before the first event. Projects, threads, messages and runs
are stored in the API's SQLite; desktop signs in to it with a real Better Auth
session. Alongside are initialized `apps/api` (Hono + Better Auth + SQLite),
`apps/web` (regular user portal: sign-in, sign-up, welcome, projects) and
`apps/backoffice` (React/Vite web admin). A guest in `apps/web` sees a public
landing page with mock pricing (`src/pricing.ts`, no billing); any action button
opens sign-in or sign-up. All four services are split into containers in
`docker-compose.yml`. There are no guest accounts: without a session desktop
immediately shows the sign-in screen with sign-up and demo credentials. The
sidebar has an account panel with identity, role and sign-out that returns to the
sign-in screen. The sidebar also leads with the platform brand and a selected
project switcher; below it sits the workspace navigation: Chat (opens by
default), Overview, Diagrams, Recent actions, Observability, plus a Settings page
in the footer above the theme switch and the account panel. The four project
pages are read-only mocks with static infrastructure data; Overview keeps the
summary (KPIs, workload table, cluster facts) while Diagrams holds the capacity,
cost, node-pool and workload charts. Settings holds the working appearance
switch, read-only agent runtime details and the account card that opens the same
dialog. Old anonymous sessions from previous API builds are rejected. Real tools
and approvals are not added.

## Stack

| Task | Solution |
| --- | --- |
| Desktop shell | Electron + electron-vite |
| UI | React 19 + TypeScript + Vite |
| Styles | Tailwind CSS 4 |
| Components | shadcn approach: cva + Radix + lucide, no ready-made library |
| Markdown | react-markdown + remark-gfm |
| Monorepo | pnpm workspaces |
| API | Hono + Better Auth + `better-sqlite3` |
| Web | React 19 + Vite, user portal |
| Backoffice | React 19 + Vite, served by the API at `/admin` |
| Agent now | Python FastAPI + LangGraph, HTTP/NDJSON; mock as fallback |
| Agent next | tools, approvals and a run log |

## Key decisions

- **Three processes, clear boundaries.** The renderer has no Node and sees no
  keys. Everything that touches the system lives in main. Preload exposes only a
  typed `window.rig`: invoke commands and a subscription to `chat:event`.
  `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. The CSP in
  `index.html` allows only self and inline styles.
- **Zoom is handled in main, not by the menu.** The window hides the menu bar, so
  `registerZoomShortcuts` listens to `before-input-event` and maps Ctrl/Cmd + `+`,
  `-` and `0` to `webContents.setZoomLevel`, clamped to levels -2..4 in steps of
  0.5. This keeps the shortcut working on layouts where the `+` accelerator does
  not match.
- **The event protocol is a shared type, not UI details.** `ChatEvent` in
  `packages/shared/src/types.ts` describes `status`, `tool`, `text`, `done`,
  `error`. The mock and the Python service return the same thing, so replacing the
  producer does not touch the renderer. `ChatEvent` deliberately repeats demo1's
  stream shape so the sidecar fits without reworking the UI.
- **The live agent is an HTTP client in main, the mock is the fallback.**
  `agent-client.ts` reads `demo2/.env`, checks `/health`, streams `/run` and parses
  NDJSON into `ChatEvent`. If the service is unavailable or there is no key, main
  starts `mockAgentRun` from `packages/shared` before the first event; the
  renderer and UI do not change. The model and mode come in `app:info`, so the
  sidebar shows `LIVE` or `MOCK`.
- **The project is the unit of context.** A project has environment, provider,
  region, health and description. Chat, run history and approvals are tied to the
  project. Projects, threads, messages, runs and run_event live in the API's
  SQLite; every row is scoped by `user_id`, so the renderer knows nothing about
  the database and goes through IPC.
- **No guest accounts, desktop requires sign-in immediately.** `api-client.ts`
  does not create a session itself: `getAccount()` returns `null` if the cookie
  does not give a valid session, and the renderer shows `LoginScreen`. The refresh
  cookie is encrypted through Electron `safeStorage` (OS keychain) in
  `app.getPath('userData')/api-session.json`; data goes with a 15-minute JWT access
  token from `/api/auth/token`, and the cookie remains only for exchanging it for a
  new token. Old anonymous users and sessions from previous SQLite API builds are
  rejected in `sessionMiddleware`, and the `anonymous` plugin is removed.
- **Sign-in is a separate screen, the account panel is a dialog.** `LoginScreen`
  signs in/signs up with email/password and fills in demo credentials from
  `/api/config`. The card in the sidebar opens `AccountDialog` with identity, role
  and sign-out; after sign-out main clears caches, cancels runs, and the renderer
  returns to login. Switching accounts is the same sign-out and a new sign-in.
- **The sidebar is project-first, then workspace pages.** The brand row carries
  the platform name and version; under it a switcher shows the selected project
  (health, environment, provider, region) and expands into the full project list
  with creation. The workspace nav is Chat, Overview, Diagrams, Recent actions,
  Observability; Chat is the default and keeps its draft and stream mounted while
  another page is open. Overview summarises the project (KPI cards, workload table,
  cluster facts); Diagrams separates the charts (capacity trends, cost, node pools,
  CPU and memory per workload). The four project pages are mocks: they render from
  static data in the renderer and share the page frame, so connecting real metrics
  later does not change the navigation. Settings sits in the sidebar footer: it
  owns the theme control (also mirrored in the footer for quick access), shows the
  agent runtime, model and version without editing them, and links to the account
  dialog.
- **A run is written before streaming, events at the finish.** `POST
  /api/threads/:id/runs` creates user/assistant messages and a run with the
  `running` status; `PATCH /api/runs/:id` finalizes the status, usage, text and a
  batch of events in `run_event`. If the API is unavailable, main streams as before
  and keeps projects in memory without writing to the database.
- **One run at a time.** While a reply is in progress, the composer in another
  project is blocked with an explanation rather than silently ignoring the send.
  Cancellation is an `AbortController` in main. Parallel runs will come with a
  real runtime and queue.
- **Tailwind 4 + shadcn approach without a ready-made library.** Theme tokens are
  CSS variables in `index.css`, components (`Button`, `Badge`, `Input`, `Dialog`)
  live in the repository and are edited for the product. Both light and dark
  themes ship from one token set via `light-dark()`; the default is the system
  theme, and the sidebar footer switches System / Light / Dark (stored in
  `localStorage` as `rig-theme`). The light accent is a darker cyan for text so
  it stays readable on white; `#5de3ff` remains the primary button fill.
- **Desktop repeats the landing page's visual language.** The palette comes from
  `apps/web/src/styles.css`: Linear neutrals, one cyan accent `#5de3ff`, amber
  warning and coral danger. Primary buttons are cyan with dark text, the brand is
  an `R` monogram in a frame, the app icon matches the web favicon.
- **Graphics and markdown are part of the agent reply.** Replies are rendered
  through react-markdown with GFM tables; tool calls are shown on a separate line
  above the text, and usage below the reply. This is the future base for approvals
  and tool logs.
- **pnpm workspaces without Turborepo.** Two packages (`apps/desktop`,
  `packages/shared`) do not need an orchestrator. Root scripts call `pnpm -r`.
  `onlyBuiltDependencies` allows postinstall only for Electron and esbuild.
- **NixOS — a separate dev shell.** The system Electron needs GUI libraries that
  are not in the NixOS loader path. `shell.nix` sets `LD_LIBRARY_PATH`; on
  macOS/Windows and regular distributions it is not needed.
- **Names and copy are English.** The interface is product-facing and aimed at
  infrastructure teams; documentation is English, as in demo1.
- **The API is a separate process, not part of main.** Auth and future projects
  live in `apps/api` (port 8787), not in Electron main: main stays thin, and the
  API can be started and tested without a window. Better Auth with email/password,
  a demo account, JWT and SQLite repeats demo1's proven stack;
  `sessionMiddleware`, `requireSession` and `requireAdmin` are already ready for
  routes.
- **The Python sidecar returns ChatEvent, not its own format.** `apps/agent` uses
  the same `ChatEvent` (`status` / `tool` / `text` / `done` / `error`) as the mock
  and the renderer. `/run` is NDJSON, `/health` checks the model. Protection:
  `x-agent-token` when `AGENT_SERVICE_TOKEN` is set, otherwise loopback only.
  Without `OPENCODE_API_KEY` `/run` returns 503, and the UI keeps working on the
  mock.
- **One `.env` per project.** Both services read `demo2/.env`; a local
  `apps/agent/.env` overrides it. The model key never reaches the renderer and is
  never committed.
- **The backoffice is a separate app, not a page in the API.**
  `apps/backoffice` is a standalone Vite build with Rig's dark theme: Overview,
  Users, Sessions, Audit. In dev it talks to the API through the Vite proxy on
  5174; in production the API serves `dist` at `/admin` from the same origin, so
  the session cookie works without CORS. Access is closed by `requireAdmin`; admin
  is determined by `ADMIN_EMAILS`. Analytics reads Better Auth tables directly
  (`user`, `session`, `account`); privileged actions are written to its own
  `admin_audit`. CSV export is the first such audit event and an extension example.
- **The user portal is a separate app.** `apps/web` does not require admin rights:
  without a session it shows a public landing page (chat demo, features, mock
  pricing, FAQ), its buttons lead to sign-in/sign-up, and after sign-in —
  welcome, projects and account. Pricing is a placeholder to show the client;
  there is no billing. It is not embedded in the API but lives on its own origin;
  in dev it goes through the Vite proxy, in Docker — through nginx. The admin link
  comes from `/api/config` (`ADMIN_URL`) and is visible only to admins.
- **Web and admin must be different containers.** `docker-compose.yml` starts four
  services: `web` (8080), `admin` (8081), `api` (8787), `agent` (8788). Each UI
  container is nginx with its own build and a `/api` → `api` proxy, so the session
  cookie is same-origin and CORS is not needed. The backoffice is built with
  `VITE_BASE=/` for a separate host; the same code without the variable stays at
  `/admin` for serving from the API. SQLite is in the `rig-data` volume.

## Flow of one message

```
Composer → App.sendMessage
  → window.rig.sendChat({ runId, projectId, message, history })
    → ipcMain 'chat:send'
      → streamAgentRun(...)          // POST /run to Python
        → NDJSON: status / tool / text / done
        ↳ on an error before the first event — mockAgentRun(...)
        → status planning
        → tool running → tool done
        → status thinking / executing
        → text delta...
        → done + usage
    ← webContents.send('chat:event', { runId, event })
  ← preload listener → App updates UiMessage
```

## Structure

```
apps/api/
  src/app.ts                /api/health, /api/config, /api/me, /api/auth/*, /admin
  src/auth.ts               Better Auth, demo account, admin by email
  src/db.ts                 SQLite
  src/middleware/session.ts session gates
  src/admin-store.ts        overview, users, sessions, audit, CSV
  src/project-store.ts      projects, threads, messages, runs, run_event
  src/routes/admin.ts       /api/admin/*
  src/routes/projects.ts    /api/projects, /api/threads, /api/runs
  src/schema.ts             Auth + admin + control plane migrations on start
  src/index.ts              start, ensureDemoAccount
  src/migrate.ts            manual migration run
apps/backoffice/
  vite.config.ts            base /admin, proxy /api
  src/App.tsx               session, sign-in, sections
  src/components/           Login, Shell, StatCard, Pagination
  src/pages/                Overview, Users, Sessions, Audit
  src/lib/                  useAdminData, formatting
  src/styles.css            dark theme and charts
  Dockerfile, nginx.conf    separate admin service
apps/web/
  vite.config.ts            base /, proxy /api
  src/App.tsx               guest landing, session, sign-in, welcome
  src/pricing.ts            mock pricing for the landing page
  src/components/           Landing, Login (sign-in/sign-up), Welcome
  src/styles.css            portal dark theme
  Dockerfile, nginx.conf    separate user service
apps/agent/
  pyproject.toml            FastAPI, LangGraph, OpenCode Go
  rig_agent/app.py          POST /run (NDJSON), GET /health
  rig_agent/graph.py        graph on MessagesState
  rig_agent/agents.py       prompt and project context
  rig_agent/config.py       .env and Settings
apps/desktop/
  electron.vite.config.ts   three builds: main, preload, renderer
  src/main/index.ts         window, IPC, projects store, run start
  src/main/agent-client.ts  .env, /health, NDJSON /run, fallback to mock
  src/main/api-client.ts    account, JWT token, projects, threads, runs
  src/preload/index.ts      contextBridge → RigApi
  src/preload/index.d.ts    Window.rig for the renderer
  src/renderer/src/
    App.tsx                 projects, threads, active run, event subscription, pages
    components/Sidebar.tsx  brand, project switcher, workspace nav, settings, theme switch
    components/ThemeSwitcher.tsx  system / light / dark segmented control
    components/LoginScreen.tsx
    components/NewProjectDialog.tsx
    components/AccountDialog.tsx
    components/ProjectEmptyState.tsx
    components/chat/ChatPanel.tsx
    components/pages/       PageShell, Overview, Diagrams, RecentActions, Observability, Settings, Sparkline
    components/ui/          button, badge, input, textarea, dialog
    lib/types.ts            UiMessage, ActiveRun, WorkspacePage, formatting
    lib/infra.ts            static mock infrastructure data shared by the pages
    lib/theme.ts            theme preference, apply before render
    lib/utils.ts            cn()
packages/shared/src/
  types.ts                  Project, Account, AuthConfig, ChatEvent, RigApi
  projects.ts               seed projects
  mock-agent.ts             mock runtime
shell.nix                   Electron libs for NixOS
docker-compose.yml          web / admin / api / agent
```

## Repository rules

- **Commit every change.** Any file change (code, configs, documentation) ends
  with a commit in git. No uncommitted changes should remain after a task.
- `demo2` has its own git repository rooted at `demo2/`; it is independent of
  `demo1` and the `workfinding` working folder.
- Commit messages follow Conventional Commits: `feat:`, `fix:`, `docs:`,
  `chore:`, `refactor:`, `style:`, short and to the point.
- One commit is one meaningful unit of work; do not mix unrelated changes.
- Do not commit secrets (`.env`, keys), `node_modules` or build artifacts
  (`dist`, `out`).
- Before committing, check that the project builds and passes the linter.

## Next steps

1. Sidecar auto-start and reconnect: spawn `uv run` from the desktop if the agent
   came up after the window. The HTTP client and mock fallback already exist.
2. Social sign-in in the desktop (Google/GitHub) on top of email/password and the
   account panel.
3. Multiple threads per project: the database and API are ready, the desktop
   shows the first one.
4. Backoffice: projects, agent runs, token spend, admin management.
5. Approvals: tool risk (`read` / `write` / `destructive`), a UI dialog, a run log.
6. Tools: AWS read-only, `terraform plan`, `kubectl get`.
7. Packaging: electron-builder, icon, signing, sidecar auto-start.
