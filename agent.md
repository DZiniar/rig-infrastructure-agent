# Rig frontends — project notes

Client half of Rig: the Electron desktop harness plus the user portal and the
admin backoffice, one pnpm monorepo. The API, the agent service and the data
layer live outside this repository and run on the same host (the box); the
clients only talk to them over HTTP. Architecture and ports are in
[README.md](./README.md).

## State

Desktop: projects and creation, native folder picker, mandatory two-step
onboarding (context files, then access notes), streaming chat
(`status` / `tool` / `text` / `done` / `error`), cancellation, usage, thread
history, account panel with a real Better Auth session, project permissions
page. The renderer is sandboxed; everything system-level is in main behind a
typed preload bridge. Without the API the app keeps projects in memory; without
the agent it falls back to the mock before the first event.

Web portal: public landing with mock pricing, sign-in and sign-up, welcome,
projects, account data, admin link for admins.

Backoffice: users, sessions, sign-up chart, CSV export, audit log. Built into
`apps/backoffice/dist`; in Docker it is a standalone nginx container.

## Structure

```
apps/web/          landing + user portal (Vite, Tailwind 4)
apps/backoffice/   admin console (Vite, base /admin, nginx in Docker)
apps/desktop/
  src/main/        window, IPC, projects store, agent-client, api-client,
                   project-setup, permissions
  src/preload/     contextBridge → typed window.rig
  src/renderer/    App, components (chat, pages, ui, dialogs), lib
packages/shared/   types.ts, onboarding.ts, projects.ts, mock-agent.ts
tools/             Go module, fs/main.go is rig-fs (read-only workspace tool)
scripts/           dev-all.sh, verify-commits.sh
```

## Key decisions

- **Three processes per app, clear boundaries.** The renderer has no Node and no
  keys; everything system-level lives in main. Preload exposes only typed
  `window.rig` (invoke + `chat:event`); `contextIsolation`, `sandbox`, no
  `nodeIntegration`; CSP allows self and inline styles.
- **The event protocol is shared types.** `ChatEvent` lives in
  `packages/shared/src/types.ts` and is produced by both the mock and the
  server-side agent, so replacing the producer never touches the renderer.
- **The desktop signs in.** No guest accounts. The refresh cookie is encrypted
  with Electron `safeStorage`; data requests carry a 15-minute JWT from
  `/api/auth/token`.
- **Onboarding runs on the real folder.** Context files are created with
  `writeFile(..., { flag: 'wx' })`, never overwriting user edits. Access notes
  are required and sent to the agent with every run.
- **Permissions are a file, not a database row.** `.rig/permissions.json` holds
  `read.workspace` and `read.external`; main validates it before each run.
- **Web and backoffice are separate apps and containers.** Each nginx image
  proxies `/api` to the API, so cookies stay same-origin. In Docker both join
  the external `rig` network.
- **Styling.** Tailwind 4 tokens as CSS variables in `index.css`, components
  in-repo. Light and dark from one set via `light-dark()`; default system,
  switch in the sidebar (`localStorage: rig-theme`). Palette: Linear neutrals,
  cyan accent `#5de3ff`, amber warning, coral danger.
- **Names and copy are English**, documentation too.

## Flow of one message

```
Composer → window.rig.sendChat({ runId, projectId, message, history })
  → ipcMain 'chat:send' → streamAgentRun (POST /run)
      NDJSON status / tool / text / done, mockAgentRun on early error
  ← webContents.send('chat:event', { runId, event })
  ← preload listener → App updates UiMessage
```

## Setup

1. `pnpm install`; Node 20+, pnpm 10.
2. `cp .env.example .env`, point `RIG_API_URL` and `AGENT_SERVICE_URL` at the
   box or a local API.
3. `pnpm dev` (or `make dev`); `SKIP="desktop" pnpm dev` skips the app.
4. `pnpm typecheck` and `pnpm build` before committing.

## Rules

See [CONTRIBUTING.md](./CONTRIBUTING.md). Conventional Commits, one meaningful
unit per commit, no secrets or build output, and commits authored and signed by
D. Ziniar only.

## Next

1. Auto-start the agent sidecar from the desktop and reconnect.
2. Social sign-in in the desktop.
3. Multiple threads per project (server side already supports a thread list).
4. Approvals: tool risk (`read` / `write` / `destructive`), dialog, run log.
5. Packaging: electron-builder, icon, signing.
