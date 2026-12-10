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
| Tool sandbox | [tools/fs/main.go](./tools/fs/main.go), [tools/exec/main.go](./tools/exec/main.go), [tools/ssh/main.go](./tools/ssh/main.go) |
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
`checkout-lab` checks on every push to `main` and every pull request.

## Invariants worth checking

- Clients never hold the agent token; the desktop calls `/api/agent/*` with a
  session JWT, and the API proxies NDJSON to the agent.
- The API is the only writer; SQLite rows are scoped by `user_id`.
- A run is persisted before streaming and finalized in one batch.
- The renderer is sandboxed (`contextIsolation`, `sandbox`, no `nodeIntegration`)
  and talks only through the typed preload bridge.
- The read tool rejects paths outside the workspace unless
  `.rig/permissions.json` allows external reads, and always rejects `.env` and
  private keys. `write_file` exists only with `write.workspace`, stays inside
  the root and refuses secrets, `.git` and symlinks.
- Every `write_file` and `run_command` call pauses for an approval and fails
  closed on deny, timeout, cancel or disconnect; only the approval ID and the
  decision travel back, never the frozen arguments.
- `run_command` exists only with `exec.enabled` and a non-empty command list;
  it never uses a shell, inherits no stdin, and refuses paths, sudo, shells,
  env and xargs on both the desktop and agent sides.
- `ssh_*` tools exist only with a complete `ssh` block in
  `.rig/permissions.json`. `rig-ssh` checks host keys against `known_hosts`,
  never accepts a password, uses SFTP for files, keeps every path inside the
  remote workspace and refuses secrets. Remote writes and commands are separate
  switches, reuse the approval cards, and commands reuse `exec.commands`.
- No secrets, build output or binaries in git.

## Rules for agents

See [CONTRIBUTING.md](./CONTRIBUTING.md). Conventional Commits, one meaningful
change per commit, tests alongside behaviour, and signed commits only (`main`
rejects unsigned pushes). Do not rewrite published history.

## License

MIT — [LICENSE](./LICENSE).
