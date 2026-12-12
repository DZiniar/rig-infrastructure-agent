"""HTTP surface of the Rig agent service.

`POST /run` streams Rig's existing `ChatEvent` shape as newline-delimited JSON:
`status`, `tool`, `text`, `done` and `error`, one JSON object per line. The
Electron main process can forward these unchanged once the mock producer is
swapped for this service.
"""

import asyncio
import contextlib
import hmac
import ipaddress
import json
import logging
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.errors import GraphRecursionError
from pydantic import BaseModel, Field

from .agents import project_context, saved_visuals_context, system_prompt
from .approvals import ApprovalBroker, approval_policy
from .charts import build_chart_tools
from .config import resolve_model, settings
from .diagrams import build_diagram_tools
from .graph import build_graph, build_model
from .observability import (
    build_observability_dashboard_tools,
    build_observability_tools,
)
from .stats import build_stats_tools
from .tools import (
    build_workspace_tools,
    check_ssh_target,
    docker_read_only,
    exec_commands,
    infra_access,
    read_permissions,
    ssh_target,
    write_permissions,
)

logger = logging.getLogger("rig_agent")

app = FastAPI(title="Rig agent service", version="0.1.0")

COMPACTION_PROMPT = """You compress a conversation with a person about their
infrastructure so it can continue with a much shorter context.

Write one briefing in Markdown, at most 400 words, that keeps:
- what the person wants overall and every decision already made,
- project facts the thread established: paths, hosts, ports, services, commands,
  identifiers and tool findings, with exact values,
- what is still open and the next step.

Drop greetings, restated questions, apologies and anything the project context
already states. Never invent facts. Do not call tools, do not ask questions and
do not add a closing offer. Return only the briefing, starting with a short
`## Conversation so far` heading."""


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ReadPermissions(BaseModel):
    workspace: bool = True
    external: bool = False


class WritePermissions(BaseModel):
    workspace: bool = False


class ExecPermissions(BaseModel):
    enabled: bool = False
    commands: list[str] = Field(default_factory=list)


class SshPermissions(BaseModel):
    enabled: bool = False
    host: str = ""
    port: int = 22
    user: str = ""
    workspace: str = ""
    identityFile: str = ""
    knownHosts: str = ""
    write: bool = False
    exec: bool = False


class InfraPermissions(BaseModel):
    enabled: bool = False
    docker: bool = False


class LokiPermissions(BaseModel):
    url: str = ""
    orgId: str = ""


class PrometheusPermissions(BaseModel):
    url: str = ""


class ObservabilityPermissions(BaseModel):
    enabled: bool = False
    loki: LokiPermissions = Field(default_factory=LokiPermissions)
    prometheus: PrometheusPermissions = Field(default_factory=PrometheusPermissions)


class ApprovalPermissions(BaseModel):
    read: Literal["auto", "ask"] = "auto"
    write: Literal["auto", "ask"] = "ask"
    destructive: Literal["auto", "ask"] = "ask"


class PermissionsContext(BaseModel):
    """Parsed `.rig/permissions.json`; the desktop owns the file."""

    version: int = 1
    read: ReadPermissions = Field(default_factory=ReadPermissions)
    write: WritePermissions = Field(default_factory=WritePermissions)
    exec: ExecPermissions = Field(default_factory=ExecPermissions)
    ssh: SshPermissions = Field(default_factory=SshPermissions)
    infra: InfraPermissions = Field(default_factory=InfraPermissions)
    observability: ObservabilityPermissions = Field(
        default_factory=ObservabilityPermissions
    )
    approvals: ApprovalPermissions = Field(default_factory=ApprovalPermissions)


class ProjectContext(BaseModel):
    """The project the chat belongs to; it is part of the agent's context."""

    id: str | None = None
    name: str | None = None
    description: str | None = None
    environment: str | None = None
    provider: str | None = None
    region: str | None = None
    directory: str | None = None
    accessNotes: str | None = None
    permissions: PermissionsContext | None = None


class RunRequest(BaseModel):
    runId: str = Field(min_length=1, max_length=120)
    projectId: str | None = None
    message: str = Field(min_length=1, max_length=4000)
    # One of the models the deployment allows; the default applies when unset.
    model: str | None = None
    history: list[Turn] = Field(default_factory=list)
    # Ask for a briefing that replaces the older history on the next turn.
    compact: bool = False
    project: ProjectContext | None = None
    diagrams: list[dict[str, Any]] = Field(default_factory=list)
    charts: list[dict[str, Any]] = Field(default_factory=list)
    stats: list[dict[str, Any]] = Field(default_factory=list)
    observability: list[dict[str, Any]] = Field(default_factory=list)


class SshCheckRequest(BaseModel):
    """The saved SSH block to verify; the agent host owns the key."""

    ssh: SshPermissions


class ApprovalDecision(BaseModel):
    decision: Literal["allow", "deny"]
    scope: Literal["once", "run", "forever"] = "once"


@dataclass
class RunState:
    run_id: str
    queue: asyncio.Queue[bytes | None]
    broker: ApprovalBroker


runs: dict[str, RunState] = {}


def encode(event: dict[str, Any]) -> bytes:
    """One NDJSON line, UTF-8 so non-ASCII answers survive unchanged."""
    return (json.dumps(event, ensure_ascii=False) + "\n").encode()


def _is_loopback(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return host in {"localhost", "testclient"}


def require_agent_auth(request: Request) -> None:
    """Only the Node API or the Electron main process may start runs.

    With `AGENT_SERVICE_TOKEN` set, every call must carry it in
    `x-agent-token`. Without it the service accepts loopback callers only,
    which keeps local development working while a port exposed on a network
    cannot be used to spend the model key.
    """
    if settings.service_token:
        provided = request.headers.get("x-agent-token", "")
        if not hmac.compare_digest(provided, settings.service_token):
            raise HTTPException(status_code=401, detail="Unauthorized agent request.")
        return

    client = request.client.host if request.client else ""
    if not _is_loopback(client):
        raise HTTPException(
            status_code=401,
            detail=(
                "Set AGENT_SERVICE_TOKEN to call the agent service from a "
                "non-loopback client."
            ),
        )


def chunk_text(chunk: Any) -> str:
    """Text of a streamed chunk; reasoning tokens are not part of the answer."""
    content = getattr(chunk, "content", "")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, dict) and block.get("type") in (
                "text",
                "text_delta",
            ):
                parts.append(str(block.get("text", "")))
        return "".join(parts)
    return ""


def tool_args(event: dict[str, Any]) -> dict[str, Any]:
    """Arguments of a tool that is starting, across LangGraph event shapes."""
    data = event.get("data") or {}
    raw = data.get("input")
    if isinstance(raw, dict):
        nested = raw.get("args")
        return nested if isinstance(nested, dict) else raw
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict) and isinstance(item.get("args"), dict):
                return item["args"]
    return {}


def chunk_usage(value: Any) -> tuple[int, int] | None:
    """Input/output token counts reported by the provider, when present."""
    usage = getattr(value, "usage_metadata", None)
    if not usage and isinstance(value, dict):
        usage = value.get("usage_metadata")
    if not usage:
        return None
    return int(usage.get("input_tokens", 0)), int(usage.get("output_tokens", 0))


def tool_detail(args: dict[str, Any]) -> str:
    """A short, safe label for the tool strip."""
    argv = args.get("argv")
    if isinstance(argv, list) and argv:
        return " ".join(str(item) for item in argv)[:160]
    for key in ("capability", "command", "resource", "query", "path", "name", "title"):
        value = args.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()[:160]
    return "read-only"


# These tools stream their own output while they run; replaying the return
# value after they finish would show the same text twice.
STREAMING_TOOLS = {"run_command", "ssh_run_command"}


def tool_risk(
    name: str,
    args: dict[str, Any],
    risks: dict[str, str] | None,
    docker_read: bool,
) -> str | None:
    """Risk shown on the tool card, matching the gate the tool actually used."""
    risk = risks.get(name) if risks else None
    if docker_read and name in STREAMING_TOOLS:
        argv = args.get("argv")
        if isinstance(argv, list) and docker_read_only([str(item) for item in argv]):
            return "read"
    return risk


async def pump_graph(
    graph: Any,
    messages: list[Any],
    queue: asyncio.Queue[bytes | None],
    risks: dict[str, str] | None = None,
    docker_read: bool = False,
) -> None:
    """Turn LangGraph events into ChatEvent lines on the run queue.

    Tool output and artifacts are pushed onto the same queue by the tools, so
    the consumer sees one ordered stream.
    """
    statuses: set[str] = set()
    details: dict[str, str] = {}
    answered = False
    usage = (0, 0)

    try:
        async for event in graph.astream_events(
            {"messages": messages},
            version="v2",
            config={"recursion_limit": settings.recursion_limit},
        ):
            kind = event.get("event")

            if kind == "on_chain_start" and event.get("name") == "LangGraph":
                if "planning" not in statuses:
                    statuses.add("planning")
                    queue.put_nowait(encode({"type": "status", "status": "planning"}))
                continue

            if kind == "on_chat_model_start":
                if "thinking" not in statuses:
                    statuses.add("thinking")
                    queue.put_nowait(encode({"type": "status", "status": "thinking"}))
                continue

            if kind == "on_tool_start":
                name = str(event.get("name") or "")
                args = tool_args(event)
                run_id = str(event.get("run_id") or name)
                detail = tool_detail(args)
                details[run_id] = detail
                tool = {
                    "id": run_id,
                    "name": name,
                    "detail": detail,
                    "state": "running",
                }
                risk = tool_risk(name, args, risks, docker_read)
                if risk:
                    tool["risk"] = risk
                queue.put_nowait(encode({"type": "tool", "tool": tool}))
                continue

            if kind == "on_tool_end":
                name = str(event.get("name") or "")
                args = tool_args(event)
                run_id = str(event.get("run_id") or name)
                text = chunk_text((event.get("data") or {}).get("output"))
                if name not in STREAMING_TOOLS and text:
                    queue.put_nowait(
                        encode(
                            {
                                "type": "tool_output",
                                "name": name,
                                "stream": "stdout",
                                "delta": text,
                            }
                        )
                    )
                tool = {
                    "id": run_id,
                    "name": name,
                    "detail": details.pop(run_id, "done"),
                    "state": "done",
                }
                # Streaming tools already sent their chunks. Attach the final
                # text to the completed call so the output survives in the
                # transcript and in the saved run.
                if text:
                    tool["output"] = text
                risk = tool_risk(name, args, risks, docker_read)
                if risk:
                    tool["risk"] = risk
                queue.put_nowait(encode({"type": "tool", "tool": tool}))
                # The model reads the tool output next; show that it is working
                # instead of leaving the old tool status on screen.
                queue.put_nowait(encode({"type": "status", "status": "thinking"}))
                continue

            if kind == "on_tool_error":
                name = str(event.get("name") or "")
                args = tool_args(event)
                run_id = str(event.get("run_id") or name)
                tool = {
                    "id": run_id,
                    "name": name,
                    "detail": details.pop(run_id, "denied or failed"),
                    "state": "error",
                }
                raw_error = (event.get("data") or {}).get("error")
                error_text = " ".join(str(raw_error or "").split())
                if error_text:
                    tool["output"] = error_text[:4000]
                risk = tool_risk(name, args, risks, docker_read)
                if risk:
                    tool["risk"] = risk
                queue.put_nowait(encode({"type": "tool", "tool": tool}))
                queue.put_nowait(encode({"type": "status", "status": "thinking"}))
                continue

            if kind == "on_chat_model_stream":
                text = chunk_text(event["data"]["chunk"])
                if text:
                    if not answered:
                        answered = True
                        queue.put_nowait(
                            encode({"type": "status", "status": "executing"})
                        )
                    queue.put_nowait(encode({"type": "text", "delta": text}))
                continue

            if kind == "on_chat_model_end":
                reported = chunk_usage(event["data"].get("output"))
                if reported:
                    usage = reported
                continue
    except asyncio.CancelledError:
        raise
    except GraphRecursionError:
        # A long but legitimate run can hit the step limit; say so instead of
        # the generic failure message.
        logger.warning("Agent run hit the %d-step limit", settings.recursion_limit)
        queue.put_nowait(
            encode(
                {
                    "type": "error",
                    "message": (
                        f"The run stopped after {settings.recursion_limit} "
                        "steps. Ask for a narrower task, or raise "
                        "AGENT_RECURSION_LIMIT."
                    ),
                }
            )
        )
        return
    except Exception:
        logger.exception("Agent run failed")
        queue.put_nowait(
            encode(
                {
                    "type": "error",
                    "message": "The agent run failed. Check the service log.",
                }
            )
        )
        return
    else:
        queue.put_nowait(
            encode(
                {
                    "type": "done",
                    "usage": {
                        "inputTokens": usage[0],
                        "outputTokens": usage[1],
                    },
                }
            )
        )
    finally:
        queue.put_nowait(None)


async def relay_run(
    queue: asyncio.Queue[bytes | None],
    pump: asyncio.Task[None],
    request: Request,
    on_stop: Callable[[], None],
) -> AsyncIterator[bytes]:
    """Forward queued NDJSON lines until the graph ends or the client leaves."""
    try:
        while True:
            item = await queue.get()
            if item is None:
                break
            if await request.is_disconnected():
                return
            yield item
    finally:
        pump.cancel()
        on_stop()
        with contextlib.suppress(asyncio.CancelledError):
            await pump


async def run_agent(body: RunRequest, request: Request) -> AsyncIterator[bytes]:
    model = build_model(settings, body.runId, resolve_model(settings, body.model))
    queue: asyncio.Queue[bytes | None] = asyncio.Queue()

    def emit(event: dict[str, Any]) -> None:
        queue.put_nowait(encode(event))

    messages = [
        HumanMessage(content=turn.content)
        if turn.role == "user"
        else AIMessage(content=turn.content)
        for turn in body.history
    ]
    messages.append(HumanMessage(content=body.message))

    # `/compact` asks for a briefing, not an answer: no project context, no
    # tools and no approvals. The briefing becomes the first turn of the
    # shortened history the desktop sends next time.
    if body.compact:
        graph = build_graph(model, [], COMPACTION_PROMPT)
        pump = asyncio.create_task(pump_graph(graph, messages, queue))
        async for item in relay_run(queue, pump, request, lambda: None):
            yield item
        return

    project = body.project
    context = project_context(
        name=project.name if project else None,
        environment=project.environment if project else None,
        provider=project.provider if project else None,
        region=project.region if project else None,
        description=project.description if project else None,
        directory=project.directory if project else None,
        access_notes=project.accessNotes if project else None,
    )
    permissions_payload = (
        project.permissions.model_dump() if project and project.permissions else None
    )
    broker = ApprovalBroker(
        body.runId,
        emit,
        approval_policy(permissions_payload),
        settings.approval_timeout,
    )
    run = RunState(run_id=body.runId, queue=queue, broker=broker)
    runs[body.runId] = run

    specs = build_workspace_tools(
        project.directory if project else None,
        permissions_payload,
        emit=emit,
        run_id=body.runId,
        approve=broker.request,
    )
    chart_tool, read_charts_tool = build_chart_tools(emit, body.charts)
    stats_tool, read_stats_tool = build_stats_tools(emit, body.stats)
    diagram_tool, read_diagrams_tool = build_diagram_tools(emit, body.diagrams)
    observability_tools, observability_sources = build_observability_tools(
        permissions_payload
    )
    dashboard_tools = build_observability_dashboard_tools(emit, body.observability)
    tools = [
        chart_tool,
        stats_tool,
        diagram_tool,
        read_charts_tool,
        read_stats_tool,
        read_diagrams_tool,
        *observability_tools,
        *dashboard_tools,
        *(spec.tool for spec in specs),
    ]
    risks = {spec.tool.name: spec.risk for spec in specs} | {
        chart_tool.name: "read",
        stats_tool.name: "read",
        diagram_tool.name: "read",
        read_charts_tool.name: "read",
        read_stats_tool.name: "read",
        read_diagrams_tool.name: "read",
    }
    risks.update({tool.name: "read" for tool in observability_tools})
    risks.update({tool.name: "read" for tool in dashboard_tools})
    workspace_read, external_read = read_permissions(permissions_payload)
    workspace_write = write_permissions(permissions_payload)
    commands = exec_commands(permissions_payload)
    remote = ssh_target(permissions_payload)
    infra_enabled, docker_enabled = infra_access(permissions_payload)
    bound = {spec.tool.name for spec in specs}
    infra_enabled = infra_enabled and "infra_overview" in bound
    docker_enabled = docker_enabled and "docker_overview" in bound
    ssh_available = any(name.startswith("ssh_") for name in bound)
    if not ssh_available:
        remote = None
    prompt = system_prompt(
        tools_available=bool(specs),
        workspace_read=workspace_read,
        external_read=external_read,
        write_workspace=workspace_write,
        exec_commands=commands,
        ssh_target=remote,
        ssh_available=ssh_available,
        infra_enabled=infra_enabled,
        docker_enabled=docker_enabled,
        observability_sources=observability_sources,
        permission_requests=True,
        charts=True,
        saved_visuals=saved_visuals_context(
            body.diagrams, body.charts, body.stats, body.observability
        ),
    )
    if context:
        prompt = f"{prompt}\n\n{context}"

    graph = build_graph(model, tools, prompt)

    pump = asyncio.create_task(
        pump_graph(
            graph,
            messages,
            queue,
            risks,
            docker_read=docker_enabled,
        )
    )

    def stop() -> None:
        broker.deny_all("run-cancelled")
        runs.pop(body.runId, None)

    async for item in relay_run(queue, pump, request, stop):
        yield item


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "rig-agent",
        "model": settings.model,
        "models": list(getattr(settings, "models", (settings.model,))),
        "contextWindow": settings.context_window,
        "configured": settings.api_key is not None,
    }


@app.post("/ssh/check")
async def ssh_check(body: SshCheckRequest, request: Request) -> dict[str, Any]:
    """Verify one saved target without starting a run or touching files."""
    require_agent_auth(request)
    target = ssh_target({"ssh": {**body.ssh.model_dump(), "enabled": True}})
    if target is None:
        raise HTTPException(status_code=400, detail="The SSH target is incomplete.")

    data, error = await check_ssh_target(target)
    if error:
        raise HTTPException(
            status_code=502,
            detail=error.removeprefix("Error: "),
        )
    return data or {}


@app.post("/runs/{run_id}/approvals/{approval_id}")
async def decide(
    run_id: str,
    approval_id: str,
    body: ApprovalDecision,
    request: Request,
) -> dict[str, bool]:
    """Resolve one paused tool call over a second HTTP request."""
    require_agent_auth(request)
    run = runs.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Unknown run.")
    try:
        run.broker.resolve(approval_id, body.decision, body.scope)
    except KeyError:
        raise HTTPException(status_code=404, detail="Unknown approval.")
    except ValueError:
        raise HTTPException(status_code=409, detail="Approval already decided.")
    return {"ok": True}


@app.post("/run")
async def run(body: RunRequest, request: Request) -> StreamingResponse:
    require_agent_auth(request)

    if not settings.api_key:
        raise HTTPException(
            status_code=503,
            detail="OPENCODE_API_KEY is not set for the agent service.",
        )
    if body.runId in runs:
        raise HTTPException(status_code=409, detail="Run already in progress.")

    return StreamingResponse(
        run_agent(body, request),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
