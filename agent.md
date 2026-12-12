# Rig — project notes

Open-source desktop harness for infrastructure: the user opens a project (environment, provider, region) and talks to an agent that sees the project context, calls read-only tools and asks for confirmation before changes. Reference point is t3code, but the focus is infrastructure, not code editing. Electron app; the earlier Go/TUI `rig` is gone, the name and idea stay.

## State

Working skeleton with a live agent. Electron window, projects and creation, streaming chat (`status` / `tool` / `text` / `done` / `error`), cancellation, usage, typed IPC through preload, project-first sidebar. Creating a project starts with the native folder picker, then opens mandatory two-step onboarding: Rig scans the folder for `agent.md`, `README.md`, `.env.example` and `.gitignore`, shows what is ready and creates missing files on request; the second step records the required run/access instructions for the agent. The dialog cannot be skipped. Desktop reaches the agent through the API's `/api/agent` proxy, which streams NDJSON and shows the model with `LIVE`; without a key or with the service off it falls back to the mock before the first event. Projects, threads, messages and runs live in the API's SQLite; desktop signs in with a real Better Auth session. Also present: `apps/api`, user portal `apps/web` (sign-in, sign-up, welcome, projects, mock pricing — no billing), backoffice `apps/backoffice` (users, sessions, audit, CSV). Four services in `docker-compose.yml`. No guest accounts. Page mocks: Recent actions, Observability (static infrastructure data); Overview and Diagrams show only what the agent saved in the run log. Settings has the working theme switch, runtime details and the account card. New workspaces are seeded with `checkout-lab`, a mock target project kept in `examples/checkout-lab`: a storefront served by the gateway plus catalog, orders, payments, notifications, a logger and a simulated shopper service. The live agent has workspace read tools, an approval-gated `write_file` (opt-in through `write.workspace`) and an opt-in, approval-gated `run_command`, all backed by Go binaries; disabled capabilities can be requested with `request_permission`, either for one run or permanently, and approvals live in `docs/APPROVALS.md`. Each project carries `.rig/permissions.json`; the Permissions page picks it up or creates it and controls reads, the write flag, the command allowlist and one optional SSH target with separate remote write and remote command switches. Onboarding reads the access notes, prefills an `ssh user@host` target and verifies it before the project is finished. The saved target reconnects automatically when the project opens and before a run; a plaque at the top of the chat shows the session with Reconnect and Disconnect.

## Stack

| Task | Solution |
| --- | --- |
| Desktop | Electron + electron-vite |
| UI | React 19 + TypeScript + Vite, Tailwind CSS 4 |
| Components | shadcn approach: cva + Radix + lucide, no ready-made library |
| Monorepo | pnpm workspaces (no Turborepo) |
| API | Hono + Better Auth + `better-sqlite3` |
| Web / Backoffice | React 19 + Vite (portal / admin, served at `/admin` in prod) |
| Agent | Python FastAPI + LangGraph, HTTP/NDJSON; mock fallback |
| Tools | Go binaries in `bin/` (standard library only), called by the agent |

## Structure

```
apps/api/            Hono: auth, projects, threads, runs, admin, /admin static
  src/app.ts, auth.ts, db.ts, schema.ts, migrate.ts
  src/middleware/session.ts, admin-store.ts, project-store.ts
  src/routes/admin.ts, routes/projects.ts
apps/web/            user portal (Vite, nginx in Docker)
apps/backoffice/     web admin (Vite, base /admin, nginx in Docker)
apps/agent/          FastAPI + LangGraph: /run (NDJSON), /health
  rig_agent/tools.py   wrappers around one bin/rig-* binary per tool
apps/desktop/
  src/main/          window, IPC, projects store, agent-client, api-client, project-setup, permissions, ssh-session
  src/preload/       contextBridge → typed window.rig
  src/renderer/src/  App, components/ (chat, pages, ui, NewProjectDialog, OnboardingDialog), lib/
packages/shared/src/ types.ts, onboarding.ts, projects.ts, permissions.ts, ssh.ts, mock-agent.ts
examples/checkout-lab/  mock target: storefront, gateway, catalog, orders, payments, notifications, logger, activity
tools/               Go module for the tools; fs/main.go, exec/main.go, ssh/main.go
bin/                 built tools, git-ignored (make tools)
shell.nix            Electron libs for NixOS
docker-compose.yml   web / admin / api / agent
```

## Key decisions

- **Three processes, clear boundaries.** Renderer has no Node and no keys; everything system-level lives in main. Preload exposes only typed `window.rig` (invoke + `chat:event` subscription). `contextIsolation`, `sandbox`, no `nodeIntegration`; CSP allows only self and inline styles.
- **Event protocol is shared types.** `ChatEvent` in `packages/shared/src/types.ts` (`status`, `tool`, `text`, `chart`, `stats`, `done`, `error`) is produced by both the mock and the Python service, so replacing the producer does not touch the renderer. It repeats demo1's stream shape.
- **Live agent in main, mock as fallback.** `agent-client.ts` calls the API proxy (`/api/agent/health`, `/api/agent/run`) with the session JWT, parses NDJSON; on error before the first event main falls back to `mockAgentRun`. Model and mode arrive in `app:info` for the `LIVE` / `MOCK` badge.
- **Project is the unit of context.** Environment, provider, region, health, description, local folder and access notes; chat, runs and approvals are tied to it. Every row is scoped by `user_id`; the renderer goes through IPC only.
- **Onboarding runs on the real folder.** The folder is chosen with `dialog.showOpenDialog` in main and stored on the project. `project-setup.ts` scans it for the four context files, creates missing ones from templates with `writeFile(..., { flag: 'wx' })` (never overwriting user edits), and saves the access notes as project data. Onboarding is a two-step dialog: context files, then a required access-instructions step; it has no skip button and ignores Escape/overlay dismissal. A project stays marked `todo` until setup is finished; it can be reopened from the project menu. The live agent receives the access notes in its project context.
- **Sign-in is required.** No anonymous plugin, no guest accounts; old anonymous sessions are rejected in `sessionMiddleware`. Refresh cookie encrypted via `safeStorage` in `userData/api-session.json`, data requests use a 15-minute JWT from `/api/auth/token`. Sidebar account card opens `AccountDialog`.
- **A run is written before streaming, events at the finish.** `POST /api/threads/:id/runs` creates messages and a `running` run; `PATCH /api/runs/:id` finalizes status, usage, text and a batch of `run_event`. If the API is down, main keeps projects in memory.
- **One run at a time.** Other composers are blocked with an explanation; cancellation via `AbortController` in main. Parallel runs come with a real runtime.
- **API is a separate process (8787), not part of main**, so it can run and be tested without a window. Repeat demo1's stack: Better Auth email/password, demo account, JWT, SQLite.
- **Python sidecar returns `ChatEvent`, not its own format.** `/run` NDJSON, `/health` checks the model. `x-agent-token` when `AGENT_SERVICE_TOKEN` is set, otherwise loopback only; without `OPENCODE_API_KEY` `/run` returns 503 and the UI stays on the mock.
- **Tools are executables, not Python code.** Every access tool is its own Go binary in `bin/` with a small JSON CLI contract and its own `tools/*/main.go`; `make tools` builds `rig-list-directory`, `rig-read-file`, `rig-search-workspace`, `rig-write-file`, `rig-run-command`, the `rig-ssh-*` set, `rig-infra-*` and `rig-docker-*`. The Python service only binds each binary to the project folder and wraps it as a LangGraph tool, so a new tool needs no change to the event protocol or the renderer. `render_chart` and `render_stats` are the exceptions: they are pure Python tools because they touch no filesystem or network, and their output is data for the shared `chart` and `stats` events. Charts are bar, line, area or pie; metric tiles are preformatted headline values. `render_diagram` follows the same rule for UML-style diagrams: flow, class or sequence graphs built from nodes and arrows, saved as `diagram` events, with `read_diagrams` returning the saved specs so the agent can reuse or edit them by id; the newest version replaces the earlier one on the page. The desktop loads saved diagrams, charts and tiles before every run and sends them with the request; the prompt carries a compact summary of that baseline so the agent can answer from it without a tool, while `read_diagrams`, `read_charts` and `read_stats` return the full JSON on demand. The desktop lays a diagram out itself: it ranks nodes in the direction of the arrows, spaces the layers, routes curved arrows and labels them, and the prompt keeps the model to four to eight forward-pointing nodes with short labels. Nodes are interactive: each is a keyboard-focusable button that opens a details panel with the node's description and up to eight label/value facts about the current service (runtime, port, repository path, health endpoint, owner, status); the prompt tells the agent to fill them only from tool output and to omit unverified facts. The Overview and Diagrams pages show only what the agent saved in the run log, with no mock cards. The workspace binaries accept only paths inside the root (symlink escapes rejected) and refuse `.env` and private keys. `rig-run-command` runs one allowlisted binary with no shell, no stdin, no PTY, a fixed cwd and a hard timeout. The `rig-ssh-*` binaries reuse the same file contract over SFTP on one remote host, check host keys against `known_hosts`, keep paths inside the remote workspace and quote every argument of an allowlisted remote command. `rig-infra-*` reads `/proc`, `/sys` and systemd for host facts, ports and processes; `rig-docker-*` issues only GET requests to the Docker Engine API and drops `Config.Env` from inspect. `write_file` and `run_command` pause for a per-call approval that arrives on a second HTTP route and resolves a Future on the agent; deny, timeout, stop and disconnect fail closed. Host inventory is opt-in with `infra.enabled`, Docker additionally with `infra.docker`; both are read-only, and read-only `docker` calls in an allowlisted `run_command` or `ssh_run_command` count as reads while `infra.docker` is on, so they run without a card. No folder means no access tools; a missing binary removes its tool family, `request_permission` stays available for the rest, and `render_chart`, `render_stats` and `render_diagram` stay available even without a folder.
- **Permissions are a project file, not a database row.** `.rig/permissions.json` holds `read.workspace`, `read.external`, `write.workspace` and `exec.{enabled,commands}`. Main validates it, creates it from the Permissions page on request and reads it before every run, passing it to the agent service. The read tool gets `--allow-workspace` / `--allow-external`; `list` and `search` stay inside the workspace. `run_command` accepts only the list and fails closed when `exec.enabled` is false or the list is empty; both sides re-validate it (bare names only, no shells, env or xargs; the local runner also refuses sudo). `ssh_run_command` shares the allowlist and may use sudo when the host allows it without a password prompt. Capability tools stay bound but fail closed with a hint to `request_permission`; the user can grant the capability for the run or save it permanently through desktop main. External reads follow the OS account, still refuse secrets, and a malformed file falls back to project reads only. Other tools can add keys to the same file without touching the protocol.
- **An SSH session is verified, not assumed.** The SSH tools dial the host per call, so desktop main keeps the session as a verified target: every open runs `rig-ssh-check` (host key, identity, SFTP and the remote workspace), and only that result sets `connected`. The target itself stays in `.rig/permissions.json`, so a restart reconnects from the file; the renderer gets `connecting` / `connected` / `error` over IPC and shows the plaque above the chat. Onboarding parses the access notes for a target, the project open and each run reconnect it, and a changed target or sign-out drops the memory state.
- **One `.env` at the root.** Both services read the repository `.env`; `apps/agent/.env` overrides. The model key never reaches the renderer.
- **Web and admin are separate apps and containers.** `web` 8080, `admin` 8081, `api` 8787, `agent` 8788; each UI container is nginx with a `/api` proxy, so cookies are same-origin. SQLite in the `rig-data` volume.
- **Backoffice** is a standalone Vite build with Rig's dark theme; in dev proxied on 5174, in prod served by the API at `/admin`. Access closed by `requireAdmin` (`ADMIN_EMAILS`); reads Better Auth tables, privileged actions go to `admin_audit` (CSV export is the first event).
- **Styling.** Tailwind 4 tokens as CSS variables in `index.css`, components in-repo and editable. Light and dark from one token set via `light-dark()`; default system, switch System/Light/Dark in the sidebar footer (`localStorage: rig-theme`). Palette from `apps/web/src/styles.css`: Linear neutrals, cyan accent `#5de3ff`, amber warning, coral danger.
- **The demo target is a Compose stack, not an SSH tool.** `examples/checkout-lab` contains only the application: a storefront served by the gateway, catalog, orders, payments, notifications, a logger and a simulated shopper service, all in memory. It is meant to run on a test server; the project deliberately has no upload scripts, keys or host configuration. Secrets are placeholders in `.env.example`, a generated `.env` is git-ignored, and the gateway uses them for internal, admin and webhook checks. The chain is real: orders calls catalog and payments, payments sends a receipt through notifications, and every service posts to the logger. `activity` is a static Go binary on `scratch` (a few megabytes) that places one real order per minute so the Docker and log tools always have fresh, plausible events.
- **NixOS dev shell** (`shell.nix`) sets `LD_LIBRARY_PATH` for Electron; not needed on macOS/Windows/regular distros.
- **Open source first.** The MIT core is the product; the landing links the repository, docs and license in the hero, nav and footer, and describes self-hosting before paid plans. Hosted and Enterprise are marked early access because there is no billing integration; the pricing table sells hosting and team controls, not features that do not exist yet.
- **Names and copy are English**, documentation too.

## Flow of one message

```
Composer → window.rig.sendChat({ runId, projectId, message, history })
  → ipcMain 'chat:send' → streamAgentRun (POST /run)
      NDJSON status / tool / text / done, mockAgentRun on early error
  ← webContents.send('chat:event', { runId, event })
  ← preload listener → App updates UiMessage
```

The composer footer shows a context meter: the last finished run's input plus
output against `AGENT_CONTEXT_WINDOW`, which the agent reports in `/health` and
`app:info`. It turns amber at 75% and red at 90%, so a long thread is visible
before the model starts dropping history.

## Setup

1. `pnpm install`; install Node 20+, `uv` and Go 1.25+.
2. `make tools` builds the `bin/rig-*` binaries; without the workspace ones the agent runs without workspace tools. The same command builds the `rig-infra-*` and `rig-docker-*` binaries, which add host and container state when the project enables them.
3. `cp .env.example .env`, set `BETTER_AUTH_SECRET` and `OPENCODE_API_KEY`.
4. `pnpm dev` starts the desktop and its local Python sidecar; `pnpm dev:all` starts API, agent, backoffice, portal and desktop (`SKIP="desktop"` to skip the app).
5. `pnpm build` and typecheck/lint before committing.

## Repository rules

- Commit every change; no uncommitted changes after a task.
- Author every commit as the repository owner (`D. Ziniar <138187815+DZiniar@users.noreply.github.com>`) and sign it with the owner's SSH key; never commit under another identity.
- Conventional Commits, short and to the point; one commit = one meaningful unit.
- No secrets, `node_modules`, `dist`, `out`.
- Check build and linter before committing.

## Next steps

Tracked in GitHub issues: <https://github.com/DZiniar/rig-infrastructure-agent/issues>.

1. ~~Sidecar auto-start and reconnect; spawn `uv run` from desktop~~ — done, [#1](https://github.com/DZiniar/rig-infrastructure-agent/issues/1).
2. Social sign-in in the desktop — [#2](https://github.com/DZiniar/rig-infrastructure-agent/issues/2).
3. Multiple threads per project (DB and API ready) — [#3](https://github.com/DZiniar/rig-infrastructure-agent/issues/3).
4. Backoffice: projects, agent runs, token spend, admin management — [#4](https://github.com/DZiniar/rig-infrastructure-agent/issues/4).
5. Approvals: tool risk (`read` / `write` / `destructive`), dialog, run log — [#5](https://github.com/DZiniar/rig-infrastructure-agent/issues/5).
6. More tools: AWS read-only, `terraform plan`, `kubectl get` — [#6](https://github.com/DZiniar/rig-infrastructure-agent/issues/6).
7. Packaging: electron-builder, icon, signing, sidecar — [#7](https://github.com/DZiniar/rig-infrastructure-agent/issues/7).
