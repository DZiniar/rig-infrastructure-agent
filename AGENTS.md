# AGENTS.md

Entry point for AI agents and reviewers who need to understand Rig quickly.

**Rig is an open source AI infrastructure agent harness**: an Electron desktop
app where a user opens a project, talks to an agent that sees the project
context, and watches it call tools: workspace reads by default, one optional
SSH target, allowlisted commands when the project opts in. Around it: a public landing and user portal,
an admin backoffice, a Hono API with real auth and SQLite, a Python LangGraph
agent, and workspace tools in Go. MIT licensed, free to
self-host; hosted plans are early access and optional.

- Repository: <https://github.com/DZiniar/rig-infrastructure-agent>
- Live: <https://rig.dziniar.dev> · Admin: <https://admin.rig.dziniar.dev>
- Deployment: [docs/deployment.md](./docs/deployment.md)
- Observability plan: [docs/OBSERVABILITY.md](./docs/OBSERVABILITY.md)
- Read next: [README.md](./README.md) (architecture, screenshots, backend principles)
- Scope: the full stack is in this repository; nothing is kept private.

## Fast path (what to look at)

| Goal | File |
| --- | --- |
| Understand the product | [README.md](./README.md), [docs/screenshots/landing.png](./docs/screenshots/landing.png) |
| Architecture and ports | README → “Architecture”, [docker-compose.yml](./docker-compose.yml) |
| Backend decisions | README → “Backend principles” |
| Agent runtime | [apps/agent/rig_agent/app.py](./apps/agent/rig_agent/app.py), [graph.py](./apps/agent/rig_agent/graph.py), [agents.py](./apps/agent/rig_agent/agents.py) |
| Agent proxy and auth | [apps/api/src/routes/agent.ts](./apps/api/src/routes/agent.ts), [apps/api/src/middleware/session.ts](./apps/api/src/middleware/session.ts) |
| Data model | [apps/api/src/schema.ts](./apps/api/src/schema.ts), [project-store.ts](./apps/api/src/project-store.ts) |
| Desktop IPC and agent client | [apps/desktop/src/main/index.ts](./apps/desktop/src/main/index.ts), [agent-client.ts](./apps/desktop/src/main/agent-client.ts), [preload/index.ts](./apps/desktop/src/preload/index.ts) |
| Shared contracts | [packages/shared/src/types.ts](./packages/shared/src/types.ts), [events.ts](./packages/shared/src/events.ts), [permissions.ts](./packages/shared/src/permissions.ts) |
| Tool sandbox | [tools/fs/main.go](./tools/fs/main.go), [tools/exec/main.go](./tools/exec/main.go), [tools/ssh/main.go](./tools/ssh/main.go), [tools/infra/main.go](./tools/infra/main.go), [tools/docker/main.go](./tools/docker/main.go) |
| Tests | [packages/shared/src/*.test.ts](./packages/shared/src), [apps/api/src](./apps/api/src), [apps/web/src](./apps/web/src), [apps/desktop/src](./apps/desktop/src), `tools/*/main_test.go`, `apps/agent/tests` |
| History and rules | [CONTRIBUTING.md](./CONTRIBUTING.md), `git log --oneline` |

## Run it

```sh
pnpm install
uv sync --directory apps/agent
make tools
cp .env.example .env      # BETTER_AUTH_SECRET, OPENCODE_API_KEY
make dev                  # api + agent + web + backoffice + desktop
```

Web only: `pnpm dev:web`. Docker: `docker compose up --build`.

## Verify it

```sh
pnpm typecheck
pnpm build
pnpm test        # vitest: shared contracts, API store, desktop, web
make test-go     # Go tools
make test-agent  # Python agent helpers
make ci          # all of the above, the same set GitHub Actions runs
```

`.github/workflows/ci.yml` runs the workspace, Go tools, Python agent and
`checkout-lab` checks on every push to `main` and every pull request. The Go
tools have their own reusable pipeline, `.github/workflows/go.yml` (gofmt, module
verification, vet, race tests with coverage, build); CI calls it so a Go failure
still blocks deploy.

## Invariants worth checking

- Clients never hold the agent token; the desktop calls `/api/agent/*` with a
  session JWT, and the API proxies NDJSON to the agent.
- The chat header offers only the models in `AGENT_MODELS` (with `AGENT_MODEL`
  first); the desktop keeps the pick on the device and sends it with each run,
  and the agent resolves an unknown id back to the default.
- The API is the only writer; SQLite rows are scoped by `user_id`.
- A run is persisted before streaming and finalized in one batch.
- `/compact` is a normal run carrying `compact: true`: the agent skips tools
  and returns a briefing, both messages are stored with the marker, and the
  next prompt starts at that exchange. A failed compaction keeps the old
  thread, and the context meter reads zero until the next answer because the
  compact run measured the long thread.
- The renderer is sandboxed (`contextIsolation`, `sandbox`, no `nodeIntegration`)
  and talks only through the typed preload bridge.
- `render_chart`, `render_stats` and `render_diagram` are pure Python tools:
  they validate the spec, then emit a `chart`, `stats` or `diagram` event.
  Charts are bar, line, area or pie with up to 24 points; metric tiles are one
  to eight preformatted values; diagrams are flow, class or sequence graphs
  with up to 16 nodes and 32 arrows. The desktop draws every spec itself; never
  accept SVG or markup from the model. It ranks nodes in arrow order, spaces
  layers, routes arrows and sizes the viewBox on its own, so the model only
  supplies data and short labels; the prompt asks for four to eight nodes and
  forward arrows. Nodes are focusable buttons: hovering one previews its
  description and facts, selecting one opens a details panel with its
  `description` and up to eight `details` label/value facts (runtime, port,
  path, health endpoint, owner, status), and the panel opens the node's
  `service` in the Observability page, which filters the log stream to that
  name. The prompt requires
  those facts to come from tool output, never invention. The desktop loads saved diagrams, charts and tiles from the
  run log before each run and sends them with the request. The system prompt
  carries a compact summary of that baseline, so the agent can answer a
  covered infrastructure question without a tool; `read_diagrams`,
  `read_charts` and `read_stats` return the full specs as JSON when it needs
  exact values or older items. Passing an existing id to `render_diagram`
  replaces that diagram in place, so the Diagrams page shows one newest version
  instead of duplicates. Saved charts, tiles and diagrams live in `run_event`
  and are read back through `GET /api/projects/:projectId/charts`, `/stats` and
  `/diagrams`, which the Overview and Diagrams pages load. Neither page has
  mock content: every card there was saved by the agent. The Diagrams page
  shows one saved diagram at a time in a full-screen canvas: it opens fitted,
  drag pans, ctrl/command plus scroll zooms around the pointer, and `0` / `1`
  return to fit and actual size. The SVG carries its natural width and height
  and only the camera transform scales it, so 12px labels never stretch to the
  window; the chat card still fits the column width.
- The read tool rejects paths outside the workspace unless
  `.rig/permissions.json` allows external reads, and always rejects `.env` and
  private keys. `write_file` stays inside the root and refuses secrets, `.git`
  and symlinks.
- Capability-gated tools (`write_file`, `run_command`, `ssh_*`, `infra_*`,
  `docker_*`) are bound even when their switch is off, but fail closed with an
  error that points the model at `request_permission`. That tool always asks the
  user, regardless of the approval policy; allow once grants the capability for
  the current run, and allow forever persists the switch in
  `.rig/permissions.json` through desktop main before the agent continues.
- Every `write_file` call, and every `run_command` or `ssh_run_command` call
  unless it is a read-only Docker command, pauses for an approval and fails
  closed on deny, timeout, cancel or disconnect; only the approval ID and the
  decision travel back, never the frozen arguments. With `infra.docker` on,
  `docker ps`, `stats`, `inspect`, `logs`, `images`, `networks`, `volumes` and
  the matching `docker compose` reads count as `read` and run without a card;
  anything that can change state (`docker rm`, `compose down`, ...) stays
  destructive.
- `observability_sources`, `observability_logs` and `observability_metrics` are
  read-only and always bound. Loki/Prometheus base URLs come from the project's
  `observability` block or `RIG_LOKI_URL` / `RIG_PROMETHEUS_URL`; tokens only
  from `RIG_LOKI_TOKEN` / `RIG_PROMETHEUS_TOKEN`; both tools fail closed and
  never follow redirects. Docker logs need `infra.docker` and the
  `rig-docker-logs` binary, and accept `--since` / `--until`.
- `render_observability` and `read_observability` save and read dashboards as
  `observability` events in `run_event`. The Observability page has no mock:
  it reads `GET /api/projects/:projectId/observability`, keeps the newest
  version per dashboard id and draws panels and log filters on the client.
- `run_command` only accepts the project's command allowlist; it never uses a
  shell, inherits no stdin, and refuses paths, sudo, shells, env and xargs on
  both the desktop and agent sides. `ssh_run_command` shares the allowlist but
  may run `sudo` when the remote host allows it without a password prompt. With
  an empty list it fails closed and asks the model to request `exec` plus the
  bare command names.
- `ssh_*` tools are bound whenever the `rig-ssh-*` binaries exist; without a
  complete `ssh` block they fail closed and point at `request_permission`. The
  agent may propose the target itself (`ssh_host`, `ssh_user`, `ssh_workspace`,
  optional port, key and known_hosts), and the user approves the exact target
  once or permanently. The `rig-ssh-*` tools check host keys against `known_hosts`,
  never accepts a password, uses SFTP for files, keeps every path inside the
  remote workspace, resolves a `~/.ssh/config` alias to its `HostName` and `Port`
(and nothing else), and refuses secrets. Remote writes and commands are separate
  switches, reuse the approval cards, and commands reuse `exec.commands`.
- Host inventory (`infra_*`) exists only with `infra.enabled`, and Docker
  (`docker_*`) only with `infra.enabled` and `infra.docker`. Both are read-only:
  `rig-infra-*` reads `/proc`, `/sys` and systemd, while `rig-docker-*` issues only
  GET requests to the Docker Engine API and drops `Config.Env` from inspect.
  When an SSH target is enabled with remote commands, `docker_*` proxies the same
  read-only API through `ssh HOST docker system dial-stdio`, so the agent uses
  `docker_*` for the project host instead of wrapping `docker ps` in
  `ssh_run_command`. Neither tool writes, runs arbitrary commands or accepts a
  shell.
- The SSH session is memory-only in desktop main and is verified with
  `rig-ssh-check` at onboarding, on project open and before a run; it is never
  assumed from the saved file. The chat banner shows connected, connecting and
  failed states with reconnect and disconnect. A target change or sign-out
  drops the session; the permissions file is the only persisted state.
- No secrets, build output or binaries in git.

## Rules for agents

See [CONTRIBUTING.md](./CONTRIBUTING.md). Conventional Commits, one meaningful
change per commit, tests alongside behaviour, and signed commits only (`main`
rejects unsigned pushes). Do not rewrite published history.

## License

MIT — [LICENSE](./LICENSE).
