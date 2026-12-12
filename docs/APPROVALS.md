# Approvals

Implementation plan for the approval layer: a tool with side effects must stop,
show the user exactly what it is about to do, and continue only after an explicit
decision. Tracks issue [#5](https://github.com/DZiniar/rig-infrastructure-agent/issues/5).

Status: shipped. `write_file` is the first write tool and `run_command` is the
destructive tool behind this layer; both pause for a decision.

## Goal

- Every tool carries a risk: `read`, `write` or `destructive`.
- The agent asks before any tool whose risk is not auto-approved.
- The user sees the tool, the target and a preview (diff or command) before
  deciding.
- The decision reaches the paused tool over a second channel while the NDJSON
  stream stays open.
- Deny, timeout, disconnect and restart all fail closed: no side effect, and the
  model gets a clear error.
- Every request and decision lands in `run_event`, so a finished run is an audit
  record.

## Non-goals

- No `apply_patch` yet. `write_file` is the first write tool; a patch tool can
  reuse the same layer later.
- No host-level sandbox. The Go binaries and the OS account remain the boundary;
  approvals are a user confirmation layer, not a security boundary on their own.
- No implicit "always allow". The agent can ask for one capability with
  `request_permission`; the user may allow it once (this run) or forever, and
  forever is written to `.rig/permissions.json` by desktop main.
- No approvals for read-only tools by default. A disabled read switch makes the
  read tool fail closed until the user grants `read_workspace` or
  `read_external`.

## Current state

- The agent streams one `ChatEvent` per NDJSON line: `status`, `tool`,
  `approval`, `approval_result`, `text`, `done`, `error`
  (`packages/shared/src/types.ts`).
- `POST /run` is the stream. The API proxies it byte-for-byte and hides the
  agent token (`apps/api/src/routes/agent.ts`). The decision travels back over
  `POST /api/agent/runs/:runId/approvals/:approvalId`.
- Tools are `StructuredTool` wrappers around one Go binary per tool:
  `bin/rig-list-directory`, `bin/rig-read-file`, `bin/rig-search-workspace` and
  `bin/rig-write-file` for the workspace, `bin/rig-run-command` for one
  allowlisted command (opt-in via `exec.enabled`), and the `bin/rig-ssh-*` set
  for the same tools on one remote host over SFTP (opt-in through the `ssh`
  block) (`apps/agent/rig_agent/tools.py`). The `bin/rig-infra-*` and
  `bin/rig-docker-*` binaries add read-only host and Docker state when
  `infra.enabled` (and `infra.docker`) opt in; they never pause, because they
  cannot change anything. With an SSH target that allows remote commands,
  `docker_*` reads that host through `ssh HOST docker system dial-stdio`
  instead of the local daemon.
  Writes and commands are approval-gated; reads are not. A read-only Docker
  command (`docker ps`, `stats`, `inspect`, `logs`, `images`, `networks`,
  `volumes` and the matching `docker compose` reads) counts as a read while
  `infra.docker` is on, so the agent does not ask for one card per check. Any
  Docker command that can change state stays destructive and asks.
- The graph is a single `answer -> tools -> answer` loop with
  `ToolNode(handle_tool_errors=True)`, so a denial reaches the model as an
  error (`apps/agent/rig_agent/graph.py`).
- The desktop forwards events over IPC, tracks pending approvals per run,
  responds through the API proxy, and persists the run when it finishes
  (`apps/desktop/src/main/index.ts`).

## Concepts

| Term | Meaning |
| --- | --- |
| Risk | `read`, `write`, `destructive`; chosen by the tool implementation from the arguments, never by the model |
| Policy | Which risks need a decision; from `.rig/permissions.json`, conservative default |
| Approval | One pending request bound to one tool call and one run |
| Scope | `once` allows this call only; `run` allows later calls of the same tool in this run; `forever` persists a permission request |
| Decision | `allow` or `deny`; timeout and disconnect behave as `deny` |
| Permission request | A `request_permission` approval asking for one disabled capability, not a concrete tool call |

## Rules

1. **Deny by default.** A missing, malformed or unknown policy means `write` and
   `destructive` ask. `destructive` cannot be set to `auto` in v1.
2. **The model cannot set risk.** Risk lives next to the tool implementation.
3. **Frozen arguments.** The preview and the executed arguments are the same
   object. The renderer only sends an approval ID and a decision; it never sends
   arguments back.
4. **One use.** An approval ID is consumed by the first decision. Replays return
   `409`, unknown IDs return `404`.
5. **Fail closed.** Timeout, abort, process exit and disconnect resolve pending
   approvals as `deny` and cancel the tool.
6. **Secrets stay out of previews.** Reuse the workspace tools secret rules; redact
   values that look like tokens before an event leaves the agent.
7. **Bound to the owner.** The API checks that the run belongs to the signed-in
   user before forwarding a decision; the agent checks its own run registry.

## Agent-requested permissions

The agent binds capability-gated tools even when their switch is off. Calling
one raises a model-facing error that names `request_permission`. That tool takes
a `capability` (`read_workspace`, `read_external`, `write`, `exec`, `ssh`,
`ssh_write`, `ssh_exec`, `infra`, `docker`), a short `reason`, for `exec`
the bare `commands` it needs, and for SSH an `ssh` target it proposes
(`host`, `user`, `workspace`, optional `port`, `identityFile`, `knownHosts`).
It always asks, even when the approval policy is `auto`. The SSH fields let the
agent read the user's `~/.ssh/config` and propose a real target; the card shows
the host, user and remote workspace before anything is granted.

- `scope: "once"` updates only the run's permission view; the model retries the
  blocked tool and later calls in the same run keep working.
- `scope: "forever"` does the same for the run, and desktop main first applies
  the request with `applyPermissionRequest` and saves the project file. A failed
  save aborts the decision instead of letting the tool continue.
- Deny, timeout and cancel grant nothing; the model must not retry without a new
  user request.
- The approval event carries `approval.permission` so the card can label it as a
  permission request and offer **Allow forever**. Normal tool approvals never
  show that button.

## Protocol

### Shared types

Add to `packages/shared/src/types.ts`:

```ts
export type ToolRisk = 'read' | 'write' | 'destructive'
export type ApprovalDecision = 'allow' | 'deny'
export type ApprovalScope = 'once' | 'run'

export type ApprovalPreview =
  | { kind: 'text'; title: string; body: string }
  | { kind: 'diff'; title: string; patch: string }

export type ApprovalRequest = {
  /** Random UUID, generated by the agent. */
  id: string
  runId: string
  tool: string
  risk: ToolRisk
  /** One line for the card header, e.g. `write_file src/app.ts`. */
  summary: string
  /** Display-only arguments, truncated and redacted. Max 4 KB. */
  args: Record<string, unknown>
  preview?: ApprovalPreview
  /** Unix milliseconds. The agent denies after this. */
  expiresAt: number
}

export type ApprovalResult = {
  id: string
  decision: ApprovalDecision | 'timeout'
  scope: ApprovalScope
  /** Short machine-readable reason, e.g. `run-cancelled`. */
  reason?: string
}
```

Extend `ChatEvent`:

```ts
| { type: 'approval'; approval: ApprovalRequest }
| { type: 'approval_result'; result: ApprovalResult }
```

Extend `ToolCall.state` with `'waiting'`, so the tool strip can show that the
call is blocked on a decision.

### Wire examples

Request:

```json
{"type":"approval","approval":{"id":"5d0c...","runId":"run_1","tool":"write_file","risk":"write","summary":"write_file src/app.ts","args":{"path":"src/app.ts"},"preview":{"kind":"diff","title":"1 file changed","patch":"--- a/src/app.ts\n+++ b/src/app.ts\n..."},"expiresAt":1765000000000}}
```

Resolution:

```json
{"type":"approval_result","result":{"id":"5d0c...","decision":"allow","scope":"once"}}
```

Ordering guarantee: `tool(running)` -> `approval` -> `approval_result` ->
`tool(done|error)`. A denied call ends with `tool(error)`.

`packages/shared/src/events.ts` adds both types to `eventTypes` and validates the
minimal shape (`approval.id`, `approval.risk`, `result.id`, `result.decision`);
unknown or malformed events are dropped as today.

### Decision endpoint

Client to API:

```http
POST /api/agent/runs/:runId/approvals/:approvalId
Authorization: Bearer <session JWT>

{ "decision": "allow", "scope": "run" }
```

API to agent (server-side only, same proxy rules as `/run`):

```http
POST /runs/:runId/approvals/:approvalId
x-agent-token: <AGENT_SERVICE_TOKEN>

{ "decision": "allow", "scope": "run" }
```

Responses: `200 {"ok":true}`, `404` unknown run or approval, `409` already
decided, `401` unauthenticated, `403` or `404` when the run is not the user's.
`deny` ignores `scope` and always resolves to `once`.

## Policy file

`packages/shared/src/permissions.ts` gains an optional block; `version` stays `1`
because the change is additive and old files must keep working:

```json
{
  "version": 1,
  "read": { "workspace": true, "external": false },
  "approvals": {
    "read": "auto",
    "write": "ask",
    "destructive": "ask"
  }
}
```

- Missing block: `read` auto, `write` ask, `destructive` ask.
- Malformed values: fall back to the defaults above.
- `destructive: "auto"` is rejected by the parser and treated as `ask`.
- The Permissions page gets three read-only rows for now; editing `auto` for
  `write` can come with the first write tool. Do not add a global "allow all"
  switch.

`parseProjectPermissions` must preserve the block instead of dropping unknown
keys, and `defaultProjectPermissions` returns the defaults above.

## Agent service

### Run registry

`app.py` keeps active runs in memory:

```python
@dataclass
class RunState:
    run_id: str
    queue: asyncio.Queue[bytes | None]
    broker: ApprovalBroker
    allowed_tools: set[str]        # scope="run" grants
    denied: bool = False
```

`runs: dict[str, RunState]` with create on `/run` and removal in `finally`.
Concurrent runs are allowed, but each `runId` is unique.

### Broker

New `apps/agent/rig_agent/approvals.py`:

```python
class ApprovalBroker:
    async def request(
        self, *, tool: str, risk: ToolRisk, summary: str,
        args: dict, preview: ApprovalPreview | None,
    ) -> ApprovalResult: ...

    def resolve(self, approval_id: str, decision: str, scope: str) -> None: ...
    def deny_all(self, reason: str) -> None: ...
```

- `request` returns immediately if the policy says `auto` or the tool is in
  `allowed_tools`.
- Otherwise it creates a `Future`, emits `approval` through the run queue, and
  waits with `asyncio.wait_for` (default 120 s, `RIG_APPROVAL_TIMEOUT`).
- `resolve` validates the ID, sets the future once, emits `approval_result`, and
  records `scope="run"` in `allowed_tools` when allowed.
- Timeout emits `approval_result` with `decision="timeout"` and returns deny.
- `deny_all` resolves every pending approval with `reason`, used on cancel,
  disconnect and shutdown.

Approval IDs are `uuid4()`. Never derive them from the tool name or run ID.

### Tool metadata and gate

Replace `list[BaseTool]` with a small spec:

```python
@dataclass(frozen=True)
class ToolSpec:
    tool: BaseTool
    risk: ToolRisk
    summary: Callable[[dict], str]
    preview: Callable[[dict], ApprovalPreview | None]
```

- `build_workspace_tools` returns `list[ToolSpec]`; all current tools are `read`.
- `build_graph` binds `[spec.tool for spec in specs]` and builds
  `ToolNode(tools, handle_tool_errors=True)`.
- Each tool coroutine starts with the gate:

```python
result = await gate(spec, args)
if result.decision != "allow":
    raise ToolException("The user denied this action.")
```

`ToolException` lets `ToolNode` hand the denial back to the model as an error
instead of crashing the run. The system prompt gains one line: actions that need
approval may be denied, and the model must not retry a denied action without a
new user request.

`read` tools still emit normal `tool` events and skip the approval event.

### Streaming merge

Tool execution happens inside `graph.astream_events`. The approval event is
produced out of band while the graph awaits the tool, so `run_agent` splits into
a producer and a consumer:

```python
queue: asyncio.Queue[bytes | None] = asyncio.Queue()
run = RunState(...)
pump = asyncio.create_task(pump_graph(graph, messages, queue, run))
try:
    while True:
        item = await queue.get()
        if item is None:
            break
        yield item
finally:
    pump.cancel()
    run.deny_all("run-cancelled")
    runs.pop(run.run_id, None)
```

`pump_graph` owns the existing formatting logic: statuses, `tool` events, text
deltas, usage and the final `done`/`error`. It puts bytes on the queue and a
final `None`. The broker puts approval events on the same queue, so ordering is
natural: the tool-start line is already queued before the tool asks.

If the generator is cancelled while a tool waits, `finally` denies the future and
cancels the pump. Verify with a test that closing the streaming response cancels
the graph task and leaves no pending approval.

### Endpoint

```python
class ApprovalDecision(BaseModel):
    decision: Literal["allow", "deny"]
    scope: Literal["once", "run"] = "once"

@app.post("/runs/{run_id}/approvals/{approval_id}")
async def decide(run_id: str, approval_id: str, body: ApprovalDecision, request: Request):
    require_agent_auth(request)
    run = runs.get(run_id)
    if run is None:
        raise HTTPException(404, "Unknown run.")
    try:
        run.broker.resolve(approval_id, body.decision, body.scope)
    except KeyError:
        raise HTTPException(404, "Unknown approval.")
    except ValueError:
        raise HTTPException(409, "Approval already decided.")
    return {"ok": True}
```

## API proxy

- Add `getRun(userId, runId)` to `apps/api/src/project-store.ts` (select by run
  and `user_id`); do not expose it as a public route.
- In `apps/api/src/routes/agent.ts`, add the decision route:
  1. Require a session (`requireSession` is already applied to `/api/agent/*`).
  2. `getRun(session.user.id, runId)`; `404` if absent, `409` if the run is not
     `running`.
  3. Forward the validated body to the agent with `x-agent-token`.
  4. Map agent `404`/`409` through unchanged; never return the agent body
     verbatim for `5xx`.
- Keep the agent URL and token server-side. The desktop continues to call only
  `/api/...`.

## Desktop

### Main process

- `agent-client.ts`: `respondToApproval(runId, approvalId, decision, scope)`
  calls the API route with `apiAuthorization()` and a 10 s timeout.
- `index.ts`: `ipcMain.handle('chat:approve', ...)` validates strings, then
  forwards. Track approvals seen per run in `streamReply`; on `chat:cancel`,
  best-effort deny every pending approval before aborting the stream. The agent
  also denies on cancellation, so a failed request must not block the abort.
- Raise `AGENT_REQUEST_TIMEOUT` default from 120 s to 600 s, or replace the
  single timer with an idle timer reset on every event. A run that waits for a
  person must not be killed at two minutes.

### Preload and shared API

Add to `RigApi` and the preload bridge:

```ts
respondToApproval: (
  runId: string,
  approvalId: string,
  decision: 'allow' | 'deny',
  scope: 'once' | 'run',
) => Promise<void>
```

### Renderer

- `UiMessage` gains `approvals?: ApprovalRequest[]`; `App.tsx` appends on
  `approval`, and on `approval_result` marks the card decided (or removes it
  after a short delay).
- New `components/chat/ApprovalCard.tsx`, rendered inside `AssistantMessage`
  above the tool strip:
  - risk badge (`read` neutral, `write` amber, `destructive` red);
  - tool name, summary and preview (`diff` in a mono block, collapsed after 20
    lines);
  - buttons: **Allow once**, **Allow `<tool>` for this run**, **Deny**;
  - countdown from `expiresAt`; on expiry the card becomes "Expired — denied".
  - `destructive` focuses **Deny**, not the allow button.
- While an approval is pending, the assistant status line says "Waiting for your
  approval" and the composer stays disabled (the run is still active). The stop
  button remains available.
- One run can have several pending approvals if the model calls parallel tools.
  Render them as a stack; each is resolved independently. Do not use a modal
  that hides the conversation; a modal is acceptable later for `destructive`
  with the full diff.
- Accessibility: card is a labelled `group`, the request is announced through
  `aria-live="polite"`, buttons are reachable by keyboard, Escape does not
  approve anything.

## Persistence and audit

No schema change: `run_event` already stores `type` and a JSON payload.

- `finishRun` receives the full event list as today, including `approval` and
  `approval_result`.
- Persisted `ToolCall`s include `risk` and the final `state`; an interrupted
  approval is not a completed decision, so nothing is invented on reload.
- Optional follow-up: `GET /api/runs/:runId/events` for the Recent actions page,
  scoped by `user_id`. Not required for the first slice.
- A crash or app close mid-approval leaves the run marked `running` in SQLite.
  That is the existing orphan-run problem, not specific to approvals. A later
  sweep can mark stale runs `cancelled`; do not block this change on it.

## Files to touch

| File | Change |
| --- | --- |
| `packages/shared/src/types.ts` | risk, approval types, events, `ToolCall.state`, `RigApi` |
| `packages/shared/src/events.ts` | accept and validate new event types |
| `packages/shared/src/permissions.ts` | optional `approvals` block, defaults |
| `packages/shared/src/*.test.ts` | parser and permission tests |
| `apps/agent/rig_agent/approvals.py` | new: policy, broker, sanitizer |
| `apps/agent/rig_agent/tools.py` | `ToolSpec`, risk, summary, preview |
| `apps/agent/rig_agent/graph.py` | bind specs, `ToolNode(handle_tool_errors=True)` |
| `apps/agent/rig_agent/app.py` | run registry, queue merge, decision endpoint |
| `apps/agent/rig_agent/agents.py` | prompt line about denials |
| `apps/agent/rig_agent/config.py` | `approval_timeout` |
| `apps/agent/tests/test_approvals.py` | new: broker, policy, timeout, cancel |
| `apps/agent/tests/test_http.py` | decision endpoint auth and status codes |
| `apps/api/src/project-store.ts` | `getRun(userId, runId)` |
| `apps/api/src/routes/agent.ts` | decision proxy with ownership check |
| `apps/api/src/app.test.ts` | proxy and ownership tests |
| `apps/desktop/src/main/agent-client.ts` | `respondToApproval` |
| `apps/desktop/src/main/index.ts` | IPC handler, cancel denies, timeout |
| `apps/desktop/src/preload/index.ts` | bridge method |
| `apps/desktop/src/renderer/src/App.tsx` | event handling and state |
| `apps/desktop/src/renderer/src/lib/types.ts` | approvals on `UiMessage` |
| `apps/desktop/src/renderer/src/components/chat/ApprovalCard.tsx` | new card |
| `apps/desktop/src/renderer/src/components/chat/ChatPanel.tsx` | render cards |
| `apps/desktop/src/renderer/src/index.css` | card styles |

## Tests

Agent (pytest/unittest, no model key needed):

1. Policy defaults: read auto, write/destructive ask, malformed file asks.
2. Broker: allow once, allow run grants the same tool and not another one,
   deny, timeout, duplicate resolution, unknown ID.
3. `deny_all` on a cancelled run resolves pending futures and the tool raises.
4. Decision endpoint: `401` without token, `404` unknown run/approval, `409`
   duplicate.
5. Streaming: a test tool with `risk="write"` emits `tool` then `approval`, stays
   open until `POST`, then emits `approval_result` and `tool(done)`.
6. Denied tool: `tool(error)`, model receives the denial text, run finishes
   `done`.
7. Closing the client cancels the graph and leaves no pending approval.

Shared (vitest):

8. `parseChatEventLine` accepts both new events and rejects missing IDs/risk.

API (vitest):

9. Decision for another user's run is `404`; a finished run is `409`.
10. Successful decision is forwarded with the agent token; the response never
    contains the token.

Desktop:

11. Main sends the decision with the session JWT and surfaces API errors.
12. Renderer shows risk, preview, countdown; buttons call
    `respondToApproval`; timeout and `approval_result` update the card.

End-to-end (manual, stays in the README runbook): start the stack, point the
agent at a test tool that writes into a scratch folder, verify allow, deny,
run-scope and timeout.

## Rollout

1. ~~Shared types, parser, permissions and tests.~~
2. ~~Agent broker, registry, queue merge and endpoint.~~
3. ~~API proxy and ownership check.~~
4. ~~Desktop IPC, preload, approval card.~~
5. ~~Audit pass: `run_event` rows for allow, deny and timeout.~~
6. ~~`write_file` behind `write.workspace`, followed by `run_command` as
   `destructive`.~~

Each step keeps `make ci` green and is its own Conventional Commit.

## Acceptance criteria

- A `write` tool call pauses the stream and shows a card with risk, target and
  preview.
- Allow once executes exactly once; allow run skips later calls of that tool in
  the same run only.
- Deny, timeout and stop produce no side effect and a visible error.
- A decision cannot be sent for another user's run, and replaying one is
  rejected.
- A completed run stores both the request and the decision.
- Read-only tools never prompt and keep their current latency.

## Open questions

- Run scope keyed by tool name (recommended, precise) or by risk (fewer prompts,
  broader grants)? This plan uses tool name.
- Should `destructive` ever be auto-approvable from the file? Current answer:
  no, not in v1.
- Should external reads (`read.external`) require approval? Keep them behind the
  existing permission toggle; revisit if the risk model needs it.
- Parallel tool calls: keep one card per call (recommended) or serialize tool
  execution? Keep parallel and stack the cards; the broker already supports
  multiple futures.
