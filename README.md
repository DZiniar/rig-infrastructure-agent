# Rig — Open Source Infrastructure Agent Harness

**Open source infrastructure agent. Open a project, talk to an agent that sees its context, reads the workspace or one remote host over SSH, proposes writes and runs the commands you allowlist — each side effect waits for your approval.**

**Live:** <https://rig.dziniar.dev> · **Admin:** <https://admin.rig.dziniar.dev> · **Code:** <https://github.com/DZiniar/rig-infrastructure-agent>

[![License: MIT](https://img.shields.io/badge/license-MIT-5de3ff?style=flat-square)](./LICENSE)
[![pnpm 10](https://img.shields.io/badge/pnpm-10-5de3ff?style=flat-square)](https://pnpm.io)
[![Node 20+](https://img.shields.io/badge/node-%E2%89%A520-5de3ff?style=flat-square)](https://nodejs.org)
[![Tests](https://img.shields.io/badge/tests-vitest%20%2B%20go%20test-5de3ff?style=flat-square)](./packages/shared/src)

![Rig web portal](./docs/screenshots/landing.png)

Rig is an open source, MIT-licensed monorepo for infrastructure work with an AI
agent: an Electron desktop app, a public web portal with a landing page, an admin
backoffice, a Hono API with real auth and SQLite, a Python agent runtime, and
workspace tools written in Go, read-only by default with opt-in writes, a
command allowlist and an opt-in SSH target. The whole stack runs locally or in
Docker on one host.

## Open source

The MIT core is free to self-host and does not depend on any hosted service.
Clone the repository, run the stack with `make dev` or Docker Compose, and bring
your own model key. Hosted and Enterprise plans on the portal are early access
for teams that want the box managed; there is no billing integration yet.

## Why it is built this way

- **The agent is grounded, not chatty.** It receives the project folder, the
  access notes written by the user, and a permissions file. It can only inspect
  files through tools that enforce their own boundaries, and it is told to
  propose a plan instead of claiming it changed infrastructure.
- **Every boundary is explicit.** The renderer has no Node access, preload
  exposes a typed bridge, the desktop never holds the agent token, the agent
  service is not published, and the API is the only writer.
- **It degrades instead of breaking.** No agent → deterministic mock. No API →
  in-memory projects. No model key → the UI says `MOCK` and keeps working.

## Repository

| Path | What it is |
| --- | --- |
| `apps/desktop` | Electron app: projects, onboarding, streaming chat, permissions |
| `apps/web` | public landing, sign-in/sign-up, welcome, projects |
| `apps/backoffice` | admin console: users, sessions, audit, CSV export |
| `apps/api` | Hono + Better Auth + SQLite: sessions, control plane, agent proxy |
| `apps/agent` | FastAPI + LangGraph: NDJSON `/run`, `/health` |
| `packages/shared` | types, event protocol, permission parser, mock agent |
| `tools/` | one Go module; every access tool is its own `main.go` and binary (`rig-list-directory`, `rig-run-command`, `rig-ssh-*`, `rig-infra-*`, `rig-docker-*`); the chart tool is pure Python |
| `examples/checkout-lab` | a small mock shop with a real service chain to try a project against |
| `docs/screenshots` | UI captures used above and below |

## Architecture

```
          browser ─────────┐            desktop (Electron)
                           ▼                    │
                  ┌─────────────────┐           │ HTTPS + JWT
                  │  web / admin    │           │
                  │  nginx + React  │           │
                  └────────┬────────┘           │
                           │ /api               │
                           ▼                    ▼
                  ┌──────────────────────────────────┐
                  │  api  :8787  Hono + Better Auth  │
                  │  SQLite (rig-data volume)        │
                  │  /api/agent/* proxy ─────────┐   │
                  └──────────────────────────────┼───┘
                                                 ▼
                                       ┌──────────────────┐
                                       │ agent :8788      │
                                       │ FastAPI+LangGraph│
                                       │ tools → binaries │
                                       └──────────────────┘
```

| Service | Port | Image | Exposure |
| --- | --- | --- | --- |
| `web` | 8080 → 80 | nginx + React build | public |
| `admin` | 8081 → 80 | nginx + React build | public, admins only |
| `api` | 8787 | Node + Hono | internal, via proxy |
| `agent` | 8788 | Python + uv | internal only |

Health: `/healthz` (frontends), `/api/health` (API), `/health` (agent).

## Quick start

```sh
pnpm install
uv sync --directory apps/agent   # Python runtime
make tools                       # one bin/rig-* binary per agent tool (Go 1.25+)
cp .env.example .env             # set BETTER_AUTH_SECRET and OPENCODE_API_KEY
make dev                         # api, agent, web, admin, desktop
```

The desktop starts the local Python agent itself when `AGENT_SERVICE_URL`
points at loopback (the default). `make dev` and `pnpm dev:all` still start it
explicitly; the desktop adopts an already healthy service instead of spawning a
second one. Set `AGENT_SERVICE_URL` to a non-loopback URL to disable that.

Individual apps:

```sh
pnpm dev:api         # http://localhost:8787
pnpm dev:agent       # http://127.0.0.1:8788
pnpm dev:web         # http://localhost:5175
pnpm dev:backoffice  # http://localhost:5174/admin/
pnpm dev             # Electron window only; API and agent must already run
```

On NixOS `make dev` restarts itself in `nix-shell` for the Electron libraries
(`NO_NIX=1` disables that). Without `OPENCODE_API_KEY` the agent answers
`/health` but not `/run`, and the desktop stays on the mock.

### Tests

```sh
pnpm test        # vitest: shared contracts, API store, desktop, web
pnpm typecheck   # tsc for every package
make test-go     # go test ./... for all Go tools
```

The vitest suites cover the shared contracts (permissions parser, NDJSON event
stream, mock agent), the API project store and agent proxy, the desktop main
process and renderer helpers, and the web portal. The Go suite covers the
workspace tools.

## How a message flows

```
Composer → window.rig.sendChat(...)
  → IPC 'chat:send' → desktop main
      → POST /api/agent/run (JWT)         ← the agent token stays on the server
          → api proxies NDJSON to agent
              → agent: LangGraph + rig-* tools
          ← status / tool / text / done
  ← webContents.send('chat:event')
  ← preload listener → renderer
```

The desktop records the run before streaming (`POST /api/threads/:id/runs`), so
a dropped connection cannot lose the prompt. Events are written in one batch
with the final status and usage when the run finishes. The composer turns that
usage into a context meter: the newest run's input plus output against the
model's `AGENT_CONTEXT_WINDOW` (default 128000), amber from 75% and red from
90%. The chat header lists the models the deployment allows (`AGENT_MODELS`,
comma-separated, default model first); the pick stays on the device and travels
with each run, while the agent falls back to `AGENT_MODEL` for an unknown id.
`/compact` asks the agent for a briefing instead of an answer: the run is
stored with a `compact` marker on both messages, the composer shows the briefing
at the compaction point, and the next prompt starts there instead of carrying
the older transcript, so the meter drops until the next answer sets it again.

## Backend principles

**One writer, one source of truth.** The API is the only service that writes to
storage. Sessions, users, projects, threads, messages, runs and run events live
in one SQLite database with explicit migrations. The agent keeps no state
between runs.

**Rows are owned by a user.** Every project, thread, run and message carries
`user_id` from the session. Admin routes are gated by `ADMIN_EMAILS` and every
privileged action is written to `admin_audit`.

**Persist first, stream second, finalize last.** The run exists in the database
before the agent is called. A run is therefore never half-written: absent,
`running`, or finished with its full event log.

**The protocol is the contract.** The agent returns `status`, `tool`,
`approval`, `approval_result`, `text`, `done`, `error` over NDJSON; the API
stores that shape and the desktop consumes the same `ChatEvent` union from
`packages/shared`. Unknown event types are ignored rather than fatal.

**The agent is not reachable from clients.** `POST /api/agent/run` and
`GET /api/agent/health` are authenticated proxies. The internal agent URL and
`AGENT_SERVICE_TOKEN` exist only in the API and agent environment; the desktop
and the browser never receive them. Direct access to port 8788 is a development
convenience on the same machine, not a supported deployment.

**The agent is stateless and tool-driven.** LangGraph receives the project root,
access notes and permissions, and calls Go binaries with a JSON CLI. Tools
enforce their own boundaries: paths stay inside the workspace unless
`.rig/permissions.json` allows external reads, symlink escapes are rejected, and
`.env`, private keys and certificates are refused.

**Remote access is explicit and reconnects itself.** The optional `ssh` block
names one host, user and remote workspace. Onboarding reads the access notes,
prefills a target (`ssh deploy@host`) and verifies it before the project is
finished. `rig-ssh-check` opens the connection once, and the desktop re-runs it
when the project opens and before a run, so a saved target returns without
another setup pass. While the session is open, the chat keeps a plaque at the
top with the target and `Reconnect` / `Disconnect`. File tools use SFTP and
never leave the remote workspace; host keys are checked against `known_hosts`,
passwords are not supported, and remote writes and commands are separate
switches that still pass through the approval cards.

**Side effects need a person.** Every write and command pauses the stream with
an approval card showing the tool, target and preview. Read-only Docker calls
(`docker ps`, `stats`, `inspect`, `logs`, images, networks, volumes and the
matching `docker compose` reads) are the exception when `infra.docker` is on:
they count as reads and never prompt, while anything that changes state stays
destructive. The decision goes back over a second authenticated route; deny,
timeout, stop and disconnect all fail closed. Read tools never prompt. When a
capability is disabled, the agent can call `request_permission`; the user may
allow it for this run only or save it permanently in `.rig/permissions.json`.

**Secrets stay server-side.** Model keys, the auth secret and the agent token
exist only in the box's environment. Clients get a 15-minute JWT and an
encrypted refresh cookie; a built frontend contains no runtime configuration.

**Real sessions, no guest mode.** Better Auth email/password, server-side
sessions, no anonymous plugin. The shared demo account exists only when
`DEMO_ACCESS` is on, which is meant for local and staging.

**Same-origin by construction.** Each frontend container proxies `/api` to the
API, so cookies work without CORS and the API can stay on the internal network.

**Simple operations.** Four containers, one network, one named volume, health
endpoints, configuration through environment variables. No broker, no cache: at
this scale SQLite plus HTTP is the whole system.

## Workspace and infrastructure tools

```sh
make tools       # build one bin/rig-* binary per agent tool
make test-go     # go test ./...
```

| Binary | What it does |
| --- | --- |
| `rig-list-directory --root DIR [--depth N] [--max N] [PATH]` | entries with type, size and mtime; skips `.git`, `node_modules`, build output |
| `rig-read-file --root DIR [--offset N] [--limit N] [--allow-workspace=BOOL] [--allow-external] PATH` | UTF-8 text in line ranges |
| `rig-search-workspace --root DIR [--glob GLOB] [--regex] QUERY [PATH]` | matching lines with path and line number |
| `rig-write-file --root DIR PATH` | create or replace one file; stdin carries the content |
| `rig-run-command --root DIR --allow LIST -- CMD` | one allowlisted command without a shell |
| `rig-ssh-list-directory --host H --user U --workspace DIR [--depth N] [PATH]` | same listing on a remote host over SFTP |
| `rig-ssh-read-file --host H --user U --workspace DIR PATH` | UTF-8 text from the remote workspace |
| `rig-ssh-search-workspace --host H --user U --workspace DIR QUERY [PATH]` | matching remote lines |
| `rig-ssh-write-file --host H --user U --workspace DIR PATH` | replace one remote file; parents must exist |
| `rig-ssh-run-command --host H --user U --workspace DIR --allow LIST -- CMD` | one allowlisted command through the remote login shell; arguments are quoted |
| `rig-ssh-check --host H --user U --workspace DIR` | verify the target, host key, identity and SFTP workspace |
| `rig-infra-overview`, `-resources`, `-network` | read-only host facts: OS, uptime, CPU, memory, disks, interfaces, routes, DNS |
| `rig-infra-ports [--max N]` | listening sockets with the owning process when the OS allows it |
| `rig-infra-processes [--limit N] [--sort rss\|cpu]` | top processes by memory or CPU time |
| `rig-infra-services [--user]` | systemd units and their state |
| `rig-docker-overview`, `-containers`, `-inspect`, `-logs`, `-stats`, `-images`, `-networks`, `-volumes` | read-only Docker daemon state over the Engine API, locally or through the configured SSH host; inspect drops `Config.Env` |

The agent wraps each command as a LangGraph tool (`list_directory`, `read_file`,
`search_workspace`, `write_file`, `run_command`, the `ssh_*` variants, the
`infra_*` inventory and the `docker_*` state tools). A new access tool is a new
binary plus a thin Python wrapper; the wire protocol and the renderer do not
change. Host inventory is opt-in with `infra.enabled`; Docker state needs both
`infra.enabled` and `infra.docker`. Both are read-only, so they never pause for
an approval. When the project has an SSH target with remote commands enabled,
`docker_*` follows that host: `rig-docker-*` proxies the read-only Engine API
through `ssh HOST docker system dial-stdio`, so the agent uses the Docker tools
instead of wrapping `docker ps` in `ssh_run_command`. The same switch also lets
the allowlisted `run_command` and `ssh_run_command` run read-only Docker calls
(`docker ps`, `stats`, `inspect`, `logs`, `images`, `networks`, `volumes`,
`docker compose ps`/`logs`/`config`) without a per-call card; state-changing
Docker commands still ask.

The agent can also draw charts with `render_chart` and headline metric tiles
with `render_stats`. Both are pure Python tools because they read no files and
talk to no host: the model supplies the data, the tools validate it and emit a
`chart` or `stats` event. Charts come as bar, line, area or pie with up to 24
label/value points; metric tiles are one to eight preformatted values with an
optional hint and trend. The desktop renders both in the chat, and the Overview
page lists what the agent saved from the project's run log — there is no mock
dashboard. Charts and tiles never need an approval and stay available even when
the project has no folder yet.

`render_diagram` draws UML-style diagrams the same way: nodes and arrows as
data, never SVG. Flow diagrams show boxes and dependencies, class diagrams add
fields and methods, and sequence diagrams show participants and ordered
messages. The desktop ranks nodes in the direction of the arrows, spaces the
layers, routes arrows around the boxes and labels every edge, so the model
only supplies short labels and structure; the prompt asks for four to eight
nodes and forward arrows instead of one crowded picture. Nodes are
interactive: hovering a box previews its description and facts, and selecting
one opens a panel with the service description and short facts such as runtime,
port, repository path, health endpoint, owner or status. The panel also opens
the node's service in the Observability page: the agent stores the exact Docker
container, systemd unit or log service name in the node's `service` field, and
the page filters the log stream to it (older diagrams fall back to matching the
node label). The agent is told to fill those from tool output only, omitting
what it cannot verify. Every diagram is saved to the project's run log and
listed on the Diagrams page, again with no mock content. Each diagram has a
stable id. The page shows one saved diagram at a time on a full-screen canvas:
it opens fitted, drag pans, ctrl/command plus scroll zooms around the pointer,
and `0` / `1` return to fit and actual size. The SVG is drawn at its natural
size and only the camera scales, so labels stay readable at 100%.

Before every run the desktop loads the project's saved diagrams, charts and
metric tiles and sends them with the request. The agent gets a compact summary
of that baseline in its system prompt, so it can answer a question the visuals
already cover without calling a tool, and `read_diagrams`, `read_charts` and
`read_stats` return the full specs as JSON when it needs exact values or older
items. Passing an existing diagram id to `render_diagram` updates the saved
version in place instead of duplicating it.

An SSH target lives in the same project file. Add the host key first
(`ssh-keyscan -H deploy.example.com >> ~/.ssh/known_hosts`), then enable it from
the Permissions page or by hand:

```json
{
  "read": { "workspace": true, "external": false },
  "ssh": {
    "enabled": true,
    "host": "deploy.example.com",
    "port": 22,
    "user": "rig",
    "workspace": "/srv/app",
    "identityFile": "~/.ssh/id_ed25519",
    "knownHosts": "~/.ssh/known_hosts",
    "write": false,
    "exec": false
  },
  "infra": { "enabled": false, "docker": false }
}
```

`host` may also be a `~/.ssh/config` alias. The `rig-ssh-*` tools read only that
block's `HostName` and `Port` and nothing else (`ProxyCommand`, `ProxyJump`,
`IdentityFile`, `Include` and `Match` are ignored), an explicit `port` wins over
the file, and host key verification still uses the resolved address. This keeps
a target like `Host vps` / `HostName 203.0.113.10` working without repeating
the address in the project file.

## Docker

```sh
cp .env.example .env      # secret, demo access, ADMIN_EMAILS, agent key
docker compose up --build
```

| Service | URL |
| --- | --- |
| `web` | http://localhost:8080 |
| `admin` | http://localhost:8081 |
| `api` | http://localhost:8787 |
| `agent` | http://localhost:8788 |

SQLite lives in the `rig-data` volume. `ADMIN_URL` points the portal at the
backoffice; `APP_ORIGINS` must contain both public origins. Replace the compose
`BETTER_AUTH_SECRET` outside local development. For SSH and remote Docker tools
in Docker, mount the agent's key, `known_hosts` and ssh-agent socket (or set
`identityFile` to a mounted key) into the `agent` service; the host paths in the
permissions file are read inside that container. The frontend images proxy
`/api` to `api`, so only `web` and `admin` need to be exposed by a host reverse
proxy.

## Demo target

`examples/checkout-lab` is a self-contained mock shop for trying the project
view against something that looks real: a storefront served by the gateway,
catalog, orders, payments, notifications, a logger and a simulated shopper,
with a real request chain, health checks, tokens and webhook verification.

```sh
cd examples/checkout-lab
make up      # generates .env with random demo secrets
make smoke
make down
```

## Security

- Clients never see model keys, the auth secret or the agent token.
- The agent service refuses callers without `x-agent-token` unless they come
  from loopback.
- `.env`, private keys and certificates are refused by the read tool;
  `.env.example` stays readable.
- The desktop renderer runs sandboxed with context isolation and a CSP that
  allows only self and inline styles.
- History is checked for secrets before publishing; keep `.env` out of git.

## Tests and CI

```sh
pnpm test          # TypeScript: shared contracts, API, desktop and web portal
make test-agent    # Python agent HTTP and helper tests (unittest)
make test-go       # Go workspace tools
make ci            # typecheck + all tests + production build
```

GitHub Actions (`.github/workflows/ci.yml`) runs four jobs on every push to
`main` and every pull request: the pnpm workspace (typecheck, tests, build), the
Go tools, the Python agent (unittest) and the `checkout-lab` services. The Go
job calls the dedicated reusable workflow `.github/workflows/go.yml`, which
checks formatting and modules, vets, runs race tests with coverage and builds
every command. No secrets are needed; the suites use temporary databases and
folders.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Conventional Commits, one meaningful
change per commit, `pnpm typecheck`, `pnpm build` and `pnpm test` before
pushing, and **all commits must be signed** — `main` is protected by a ruleset
that rejects unsigned and force-pushed commits.

## License

MIT — see [LICENSE](./LICENSE).
