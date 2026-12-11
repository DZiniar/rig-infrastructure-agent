"""Per-call approvals for tools with side effects.

The policy says which risk levels need a person's decision. A tool whose risk
asks pauses on a Future while the HTTP stream stays open; the decision arrives
on a second request and resolves that Future. Timeout, cancellation and
shutdown all resolve as deny, so a dropped client never leaves a tool running.
"""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

ToolRisk = Literal["read", "write", "destructive"]
ApprovalDecision = Literal["allow", "deny"]
ApprovalScope = Literal["once", "run", "forever"]

DEFAULT_TIMEOUT = 120.0
MAX_ARGS_BYTES = 4_096
MAX_PREVIEW_CHARS = 16_000

DEFAULT_POLICY: dict[str, str] = {
    "read": "auto",
    "write": "ask",
    "destructive": "ask",
}

_SECRET_PATTERN = re.compile(
    r"(?i)("
    r"sk-[A-Za-z0-9_-]{8,}"
    r"|gh[pousr]_[A-Za-z0-9]{8,}"
    r"|xox[baprs]-[A-Za-z0-9-]{8,}"
    r"|Bearer\s+[A-Za-z0-9._~+/-]{8,}"
    r"|AKIA[0-9A-Z]{16}"
    r")"
)


def redact_text(value: str) -> str:
    """Hide token-shaped values before an event leaves the agent."""
    return _SECRET_PATTERN.sub("[redacted]", value)


def approval_policy(permissions: dict[str, Any] | None) -> dict[str, str]:
    """The policy block after validating what the desktop sent.

    A missing or malformed block means the conservative defaults, and a
    `destructive: "auto"` entry is always demoted to `ask`.
    """
    policy = dict(DEFAULT_POLICY)
    if not isinstance(permissions, dict):
        return policy
    block = permissions.get("approvals")
    if not isinstance(block, dict):
        return policy

    for risk in ("read", "write"):
        value = block.get(risk)
        if value in ("auto", "ask"):
            policy[risk] = value
    # Destructive tools are never auto-approved in v1.
    policy["destructive"] = "ask"
    return policy


def sanitize_value(value: Any, depth: int = 0) -> Any:
    """Display-only copy: clipped, redacted and safe to serialize."""
    if depth > 4:
        return "[…]"
    if isinstance(value, str):
        return redact_text(value[:MAX_PREVIEW_CHARS])
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, (int, float)):
        return value
    if isinstance(value, list):
        return [sanitize_value(item, depth + 1) for item in value[:50]]
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for key, item in list(value.items())[:50]:
            name = str(key)[:80]
            if re.search(r"(?i)(token|secret|password|api[_-]?key)", name):
                result[name] = "[redacted]"
            else:
                result[name] = sanitize_value(item, depth + 1)
        return result
    return redact_text(str(value)[:MAX_PREVIEW_CHARS])


def sanitize_args(args: dict[str, Any]) -> dict[str, Any]:
    """Arguments for the approval card, capped at 4 KB after sanitizing."""
    clean = sanitize_value(args)
    if not isinstance(clean, dict):
        return {"value": clean}
    serialized = repr(clean)
    if len(serialized.encode("utf-8", "replace")) <= MAX_ARGS_BYTES:
        return clean
    return {"summary": "Arguments were clipped for display."}


def sanitize_permission(
    permission: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """A permission request is small, but it still crosses the wire."""
    if not isinstance(permission, dict):
        return None
    capability = permission.get("capability")
    if not isinstance(capability, str) or not capability:
        return None
    clean: dict[str, Any] = {"capability": capability[:40]}
    commands = permission.get("commands")
    if isinstance(commands, list):
        clean["commands"] = [
            item[:64] for item in commands if isinstance(item, str)
        ][:24]
    ssh = permission.get("ssh")
    if isinstance(ssh, dict):
        target: dict[str, Any] = {}
        for key in ("host", "user", "workspace", "identityFile", "knownHosts"):
            value = ssh.get(key)
            if isinstance(value, str) and value:
                target[key] = value[:512]
        port = ssh.get("port")
        if isinstance(port, int) and not isinstance(port, bool) and 1 <= port <= 65535:
            target["port"] = port
        if target:
            clean["ssh"] = target
    return clean


def sanitize_preview(
    preview: dict[str, Any] | None,
) -> dict[str, Any] | None:
    if not isinstance(preview, dict):
        return None
    kind = preview.get("kind")
    title = redact_text(str(preview.get("title", "Preview"))[:200])
    if kind == "diff":
        patch = redact_text(str(preview.get("patch", ""))[:MAX_PREVIEW_CHARS])
        return {"kind": "diff", "title": title, "patch": patch}
    if kind == "text":
        body = redact_text(str(preview.get("body", ""))[:MAX_PREVIEW_CHARS])
        return {"kind": "text", "title": title, "body": body}
    return None


@dataclass
class _Pending:
    future: asyncio.Future[dict[str, Any]]
    tool: str


class ApprovalBroker:
    """One broker per run; owns the pending requests and run-scope grants."""

    def __init__(
        self,
        run_id: str,
        emit: Callable[[dict[str, Any]], None],
        policy: dict[str, str] | None = None,
        timeout: float = DEFAULT_TIMEOUT,
    ) -> None:
        self.run_id = run_id
        self._emit = emit
        self._policy = policy or dict(DEFAULT_POLICY)
        self._timeout = max(0.01, timeout)
        self._pending: dict[str, _Pending] = {}
        self._known: set[str] = set()
        self.allowed_tools: set[str] = set()

    async def request(
        self,
        *,
        tool: str,
        risk: ToolRisk,
        summary: str,
        args: dict[str, Any],
        preview: dict[str, Any] | None = None,
        permission: dict[str, Any] | None = None,
        force: bool = False,
    ) -> dict[str, Any]:
        mode = self._policy.get(risk, "ask")
        if risk == "destructive":
            mode = "ask"
        if not force and (mode == "auto" or tool in self.allowed_tools):
            return {"decision": "allow", "scope": "once", "reason": "auto"}

        approval_id = str(uuid.uuid4())
        self._known.add(approval_id)
        future: asyncio.Future[dict[str, Any]] = (
            asyncio.get_running_loop().create_future()
        )
        self._pending[approval_id] = _Pending(future=future, tool=tool)

        request = {
            "type": "approval",
            "approval": {
                "id": approval_id,
                "runId": self.run_id,
                "tool": tool,
                "risk": risk,
                "summary": redact_text(summary[:200]),
                "args": sanitize_args(args),
                "preview": sanitize_preview(preview),
                "permission": sanitize_permission(permission),
                "expiresAt": int((time.time() + self._timeout) * 1000),
            },
        }
        if request["approval"]["permission"] is None:
            del request["approval"]["permission"]
        self._emit(request)

        try:
            return await asyncio.wait_for(asyncio.shield(future), self._timeout)
        except asyncio.TimeoutError:
            pending = self._pending.pop(approval_id, None)
            if pending is None:
                # A decision landed just before the timer fired.
                return await future
            result = self._result(approval_id, "timeout", "once", "timeout")
            self._emit({"type": "approval_result", "result": result})
            return result

    def resolve(self, approval_id: str, decision: str, scope: str) -> None:
        """Resolve one pending request. Raises KeyError or ValueError."""
        pending = self._pending.pop(approval_id, None)
        if pending is None:
            if approval_id in self._known:
                raise ValueError("Approval already decided.")
            raise KeyError(approval_id)
        if decision not in ("allow", "deny"):
            raise ValueError("Unknown decision.")
        if scope not in ("once", "run", "forever"):
            raise ValueError("Unknown scope.")
        if decision == "deny":
            scope = "once"

        result = self._result(approval_id, decision, scope, None)
        if decision == "allow" and scope == "run":
            self.allowed_tools.add(pending.tool)
        self._emit({"type": "approval_result", "result": result})
        if not pending.future.done():
            pending.future.set_result(result)

    def deny_all(self, reason: str) -> None:
        """Resolve every pending request as deny; used on cancel and shutdown."""
        for approval_id, pending in list(self._pending.items()):
            self._pending.pop(approval_id, None)
            result = self._result(approval_id, "deny", "once", reason)
            self._emit({"type": "approval_result", "result": result})
            if not pending.future.done():
                pending.future.set_result(result)

    def _result(
        self,
        approval_id: str,
        decision: str,
        scope: str,
        reason: str | None,
    ) -> dict[str, Any]:
        result: dict[str, Any] = {
            "id": approval_id,
            "decision": decision,
            "scope": scope if scope in ("once", "run", "forever") else "once",
        }
        if reason:
            result["reason"] = reason
        return result
