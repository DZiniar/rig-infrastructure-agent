"""Workspace tools for the Rig agent.

Reads wrap `bin/rig-fs`, a small Go binary that owns path validation and file
access. Commands wrap `bin/rig-exec`, which runs one allowlisted binary without
a shell. This module only binds the binaries to the project folder, validates
the agent-side permissions and formats JSON/NDJSON for the model. A project
without a folder, or a checkout without a built binary, simply gets no tools.
"""

from __future__ import annotations

import asyncio
import difflib
import json
import os
import re
import shutil
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from langchain_core.tools import BaseTool, StructuredTool, ToolException
from pydantic import BaseModel, Field

from .approvals import ToolRisk
from .config import PROJECT_DIR

TOOL_NAME = "rig-fs"
EXEC_NAME = "rig-exec"
SSH_NAME = "rig-ssh"
INFRA_NAME = "rig-infra"
DOCKER_NAME = "rig-docker"
DEFAULT_TIMEOUT = 15.0
MAX_OUTPUT_CHARS = 24_000
MAX_ARTIFACT_CHARS = 256_000
MAX_COMMAND_CHARS = 512
MAX_ARGV = 32
MAX_WRITE_CHARS = 200_000

ApprovalGate = Callable[..., Awaitable[dict[str, Any]]]


@dataclass(frozen=True)
class ToolSpec:
    """A tool plus the metadata the approval layer needs."""

    tool: BaseTool
    risk: ToolRisk
    summary: Callable[[dict[str, Any]], str]
    preview: Callable[[dict[str, Any]], dict[str, Any] | None]

FORBIDDEN_COMMANDS = {
    "ash",
    "bash",
    "cmd",
    "csh",
    "dash",
    "doas",
    "env",
    "eval",
    "exec",
    "fish",
    "ksh",
    "powershell",
    "pwsh",
    "sh",
    "su",
    "sudo",
    "tcsh",
    "xargs",
    "zsh",
}
COMMAND_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")


class ListDirectoryInput(BaseModel):
    """Arguments of the workspace listing tool."""

    path: str = Field(
        default=".",
        description="Folder relative to the project root. Use '.' for the root.",
    )
    depth: int = Field(
        default=1,
        ge=1,
        le=5,
        description="How many levels to show. 1 lists one folder.",
    )


class ReadFileInput(BaseModel):
    """Arguments of the file reading tool."""

    path: str = Field(
        description=(
            "File path relative to the project root. When external reads are "
            "allowed, an absolute path outside the project also works."
        )
    )
    offset: int = Field(
        default=1,
        ge=1,
        description="First line to return, 1-based.",
    )
    limit: int = Field(
        default=400,
        ge=1,
        le=2000,
        description="Maximum number of lines to return.",
    )


class SearchWorkspaceInput(BaseModel):
    """Arguments of the text search tool."""

    query: str = Field(min_length=1, description="Text or pattern to find.")
    path: str = Field(
        default=".",
        description="File or folder relative to the project root.",
    )
    glob: str | None = Field(
        default=None,
        description="Only search files whose name matches this glob, e.g. '*.md'.",
    )
    regex: bool = Field(
        default=False,
        description="Treat the query as a regular expression.",
    )
    case_sensitive: bool = Field(
        default=False,
        description="Match case-sensitively.",
    )


class RunCommandInput(BaseModel):
    """Arguments of the allowlisted command runner."""

    argv: list[str] = Field(
        min_length=1,
        max_length=MAX_ARGV,
        description=(
            "Command and arguments as separate strings. The first item must be "
            "a bare binary name from the project's allowlist; no shell syntax."
        ),
    )
    timeout_seconds: int = Field(
        default=60,
        ge=1,
        le=300,
        description="Hard limit for the command, in seconds.",
    )


class ProcessListInput(BaseModel):
    """Arguments of the process inventory tool."""

    limit: int = Field(
        default=15, ge=1, le=100, description="How many processes to return."
    )
    sort: str = Field(
        default="rss",
        pattern="^(rss|cpu)$",
        description="Sort by resident memory (rss) or CPU time (cpu).",
    )


class PortListInput(BaseModel):
    """Arguments of the listening port tool."""

    max: int = Field(
        default=200, ge=1, le=500, description="Maximum ports to return."
    )


class ContainerListInput(BaseModel):
    """Arguments of the Docker container list tool."""

    all: bool = Field(
        default=True,
        description="Include stopped containers. `false` shows running ones only.",
    )
    project: str | None = Field(
        default=None,
        description="Only containers of one Docker Compose project.",
    )
    limit: int = Field(
        default=100, ge=1, le=500, description="Maximum containers to return."
    )


class ContainerRefInput(BaseModel):
    """Arguments of a tool that takes one container reference."""

    container: str = Field(
        min_length=1,
        max_length=128,
        description="Container name or ID. No paths or shell syntax.",
    )


class ContainerLogsInput(BaseModel):
    """Arguments of the Docker log tool."""

    container: str = Field(
        min_length=1,
        max_length=128,
        description="Container name or ID. No paths or shell syntax.",
    )
    tail: int = Field(
        default=200, ge=1, le=2000, description="How many lines from the end."
    )
    timestamps: bool = Field(
        default=False, description="Prefix each line with its Docker timestamp."
    )


class ContainerStatsInput(BaseModel):
    """Arguments of the Docker stats tool."""

    container: str | None = Field(
        default=None,
        description=(
            "Container name or ID. Omit it for a snapshot of every running "
            "container."
        ),
    )


class ImageListInput(BaseModel):
    """Arguments of the Docker image list tool."""

    limit: int = Field(
        default=100, ge=1, le=500, description="Maximum images to return."
    )


class WriteFileInput(BaseModel):
    """Arguments of the workspace write tool."""

    path: str = Field(
        min_length=1,
        max_length=512,
        description=(
            "File path relative to the project root. Parent folders must "
            "already exist; escaping the root is refused."
        ),
    )
    content: str = Field(
        max_length=MAX_WRITE_CHARS,
        description="Complete UTF-8 content of the file, replacing what is there.",
    )


def find_binary(name: str = TOOL_NAME) -> Path | None:
    """Locate a Rig tool binary in the repository checkout or on PATH."""
    env_names = {
        EXEC_NAME: "RIG_EXEC_BINARY",
        SSH_NAME: "RIG_SSH_BINARY",
        INFRA_NAME: "RIG_INFRA_BINARY",
        DOCKER_NAME: "RIG_DOCKER_BINARY",
    }
    env_name = env_names.get(name, "RIG_FS_BINARY")
    override = os.getenv(env_name, "").strip()
    if override:
        binary = Path(override).expanduser()
        if binary.is_file() and os.access(binary, os.X_OK):
            return binary
        return None

    candidates = [
        PROJECT_DIR / "bin" / name,
        Path(__file__).resolve().parent.parent / "bin" / name,
    ]
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate

    found = shutil.which(name)
    return Path(found) if found else None


def _timeout() -> float:
    try:
        return max(1.0, float(os.getenv("RIG_TOOL_TIMEOUT", DEFAULT_TIMEOUT)))
    except ValueError:
        return DEFAULT_TIMEOUT


def _clip(text: str) -> str:
    if len(text) <= MAX_OUTPUT_CHARS:
        return text
    return text[:MAX_OUTPUT_CHARS] + "\n… output truncated by Rig"


async def _run(
    binary: Path,
    root: str,
    command: str,
    flags: list[str],
    positional: list[str],
) -> tuple[dict[str, Any] | None, str | None]:
    """Run one read-only command; return parsed JSON or a model-facing error."""
    argv = [str(binary), command, "--root", root, *flags, *positional]
    try:
        process = await asyncio.create_subprocess_exec(
            *argv,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=root,
        )
    except OSError as error:
        return None, f"Error: could not start {TOOL_NAME}: {error}"

    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=_timeout()
        )
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        return None, (
            f"Error: {command} timed out after {_timeout():g}s. "
            "Narrow the path or the search."
        )

    if process.returncode != 0:
        detail = stderr.decode("utf-8", "replace").strip()
        return None, f"Error: {detail or f'{TOOL_NAME} exited with code {process.returncode}'}"

    try:
        return json.loads(stdout.decode("utf-8")), None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        return None, f"Error: {TOOL_NAME} returned invalid output ({error})."


async def _run_host(
    binary: Path,
    tool_name: str,
    command: str,
    flags: list[str],
    positional: list[str],
) -> tuple[dict[str, Any] | None, str | None]:
    """Run one read-only inventory command that needs no workspace root."""
    argv = [str(binary), command, *flags, *positional]
    try:
        process = await asyncio.create_subprocess_exec(
            *argv,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as error:
        return None, f"Error: could not start {tool_name}: {error}"

    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=_timeout() + 10.0
        )
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        return None, f"Error: {command} timed out after {_timeout():g}s."

    if process.returncode != 0:
        detail = stderr.decode("utf-8", "replace").strip()
        return None, f"Error: {detail or f'{tool_name} exited with code {process.returncode}'}"

    try:
        return json.loads(stdout.decode("utf-8")), None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        return None, f"Error: {tool_name} returned invalid output ({error})."


def _ssh_flags(target: dict[str, Any]) -> list[str]:
    flags = [
        "--host",
        str(target["host"]),
        "--port",
        str(target["port"]),
        "--user",
        str(target["user"]),
        "--workspace",
        str(target["workspace"]),
    ]
    if target.get("identity"):
        flags.extend(["--identity", str(target["identity"])])
    if target.get("known_hosts"):
        flags.extend(["--known-hosts", str(target["known_hosts"])])
    return flags


async def _run_ssh(
    binary: Path,
    target: dict[str, Any],
    command: str,
    flags: list[str],
    positional: list[str],
) -> tuple[dict[str, Any] | None, str | None]:
    """Run one remote read-only command; return parsed JSON or an error."""
    argv = [str(binary), command, *_ssh_flags(target), *flags, *positional]
    try:
        process = await asyncio.create_subprocess_exec(
            *argv,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as error:
        return None, f"Error: could not start {SSH_NAME}: {error}"

    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=_timeout() + 15.0
        )
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        return None, (
            f"Error: {command} timed out while talking to the remote host. "
            "Check the SSH target and try again."
        )

    if process.returncode != 0:
        detail = stderr.decode("utf-8", "replace").strip()
        return None, f"Error: {detail or f'{SSH_NAME} exited with code {process.returncode}'}"

    try:
        return json.loads(stdout.decode("utf-8")), None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        return None, f"Error: {SSH_NAME} returned invalid output ({error})."


async def _run_ssh_write(
    binary: Path,
    target: dict[str, Any],
    path: str,
    content: str,
) -> tuple[dict[str, Any] | None, str | None]:
    """Write one remote file through rig-ssh; stdin carries the content."""
    argv = [
        str(binary),
        "write",
        *_ssh_flags(target),
        "--max-bytes",
        str(MAX_WRITE_CHARS),
        path,
    ]
    try:
        process = await asyncio.create_subprocess_exec(
            *argv,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as error:
        return None, f"Error: could not start {SSH_NAME}: {error}"

    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(content.encode("utf-8")),
            timeout=_timeout() + 15.0,
        )
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        return None, f"Error: remote write timed out while talking to the host."

    if process.returncode != 0:
        detail = stderr.decode("utf-8", "replace").strip()
        return None, f"Error: {detail or f'{SSH_NAME} exited with code {process.returncode}'}"

    try:
        return json.loads(stdout.decode("utf-8")), None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        return None, f"Error: {SSH_NAME} returned invalid output ({error})."


async def _run_write(
    binary: Path,
    root: str,
    path: str,
    content: str,
) -> tuple[dict[str, Any] | None, str | None]:
    """Write one file through rig-fs; stdin carries the content."""
    argv = [
        str(binary),
        "write",
        "--root",
        root,
        "--max-bytes",
        str(MAX_WRITE_CHARS),
        path,
    ]
    try:
        process = await asyncio.create_subprocess_exec(
            *argv,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=root,
        )
    except OSError as error:
        return None, f"Error: could not start {TOOL_NAME}: {error}"

    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(content.encode("utf-8")),
            timeout=_timeout(),
        )
    except asyncio.TimeoutError:
        process.kill()
        await process.wait()
        return None, f"Error: write timed out after {_timeout():g}s."

    if process.returncode != 0:
        detail = stderr.decode("utf-8", "replace").strip()
        return None, f"Error: {detail or f'{TOOL_NAME} exited with code {process.returncode}'}"

    try:
        return json.loads(stdout.decode("utf-8")), None
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        return None, f"Error: {TOOL_NAME} returned invalid output ({error})."


def _format_list(data: dict[str, Any]) -> str:
    entries = data.get("entries") or []
    if not entries:
        return f"{data.get('path', '.')} is empty."

    lines = [f"{data.get('path', '.')}:"]
    for item in entries:
        suffix = "/" if item.get("type") == "dir" else ""
        size = item.get("size")
        detail = f" ({size} B)" if suffix == "" and size else ""
        lines.append(f"  {item.get('path', item.get('name', '?'))}{suffix}{detail}")
    if data.get("truncated"):
        lines.append("… more entries were not shown")
    return "\n".join(lines)


def _format_read(data: dict[str, Any]) -> str:
    header = (
        f"{data.get('path', '?')} "
        f"(lines {data.get('fromLine', 0)}-{data.get('toLine', 0)} "
        f"of {data.get('totalLines', 0)})"
    )
    if data.get("truncated"):
        header += " [truncated]"
    content = data.get("content") or ""
    return f"{header}\n{content}" if content else f"{header}\n(no text in this range)"


def _format_search(data: dict[str, Any]) -> str:
    matches = data.get("matches") or []
    query = data.get("query", "")
    if not matches:
        return f"No matches for {query!r} in {data.get('path', '.')}."

    lines = [f"Matches for {query!r} in {data.get('path', '.')}:"]
    for item in matches:
        lines.append(f"{item.get('path', '?')}:{item.get('line', 0)}: {item.get('text', '')}")
    if data.get("truncated"):
        lines.append("… more matches were not shown")
    return "\n".join(lines)


def normalize_command(value: str) -> str | None:
    """One allowlist entry: a bare binary name, never a path or shell snippet."""
    name = value.strip()
    if not name or len(name) > 64:
        return None
    if not COMMAND_NAME.fullmatch(name):
        return None
    if name.lower() in FORBIDDEN_COMMANDS:
        return None
    return name


def exec_commands(permissions: dict[str, Any] | None) -> list[str]:
    """The command allowlist, after re-validating what the desktop sent.

    `enabled` must be true; a malformed block yields no commands, so a broken
    permissions file can never widen the agent's access.
    """
    if not isinstance(permissions, dict):
        return []
    block = permissions.get("exec")
    if not isinstance(block, dict) or block.get("enabled") is not True:
        return []
    raw = block.get("commands")
    if not isinstance(raw, list):
        return []

    commands: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        name = normalize_command(item)
        if name is None or name in seen:
            continue
        seen.add(name)
        commands.append(name)
        if len(commands) >= 24:
            break
    return commands


SSH_HOST = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.:-]{0,253}[A-Za-z0-9])?$")
SSH_USER = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$")


def ssh_target(permissions: dict[str, Any] | None) -> dict[str, Any] | None:
    """The remote target after re-validating what the desktop sent.

    A malformed block, a partial target or a disabled switch yields None, so a
    broken permissions file can never open an SSH connection.
    """
    if not isinstance(permissions, dict):
        return None
    block = permissions.get("ssh")
    if not isinstance(block, dict) or block.get("enabled") is not True:
        return None

    host = block.get("host")
    user = block.get("user")
    workspace = block.get("workspace")
    if not isinstance(host, str) or not SSH_HOST.fullmatch(host):
        return None
    if not isinstance(user, str) or not SSH_USER.fullmatch(user):
        return None
    if (
        not isinstance(workspace, str)
        or not workspace.startswith("/")
        or len(workspace) > 512
        or any(char in workspace for char in ("\x00", "\n", "\r"))
    ):
        return None

    port = block.get("port", 22)
    if not isinstance(port, int) or isinstance(port, bool) or not 1 <= port <= 65535:
        port = 22

    def optional_path(value: Any) -> str:
        if not isinstance(value, str):
            return ""
        text = value.strip()
        if not text or len(text) > 512:
            return ""
        if not (text.startswith("/") or text.startswith("~/")):
            return ""
        if any(char in text for char in ("\x00", "\n", "\r")):
            return ""
        return text

    return {
        "host": host,
        "port": port,
        "user": user,
        "workspace": workspace,
        "identity": optional_path(block.get("identityFile")),
        "known_hosts": optional_path(block.get("knownHosts")),
        "write": block.get("write") is True,
        "exec": block.get("exec") is True,
    }


async def check_ssh_target(
    target: dict[str, Any],
) -> tuple[dict[str, Any] | None, str | None]:
    """Open the configured host once and return the resolved target.

    The check runs where the tools run, so the desktop never needs the remote
    key or known_hosts on its own machine.
    """
    binary = find_binary(SSH_NAME)
    if binary is None:
        return None, "rig-ssh is not built on the agent host."
    return await _run_ssh(binary, target, "check", [], [])


def infra_access(permissions: dict[str, Any] | None) -> tuple[bool, bool]:
    """The `infra` switches after re-validating what the desktop sent.

    The Docker switch only counts when host inventory is also on, so a broken
    or partial block can never open the Docker socket on its own.
    """
    if not isinstance(permissions, dict):
        return False, False
    block = permissions.get("infra")
    if not isinstance(block, dict) or block.get("enabled") is not True:
        return False, False
    return True, block.get("docker") is True


def validate_argv(argv: list[str], commands: list[str]) -> str | None:
    """Model-facing error for an unusable argv, or None."""
    if not argv:
        return "Error: argv must contain a command."
    if len(argv) > MAX_ARGV:
        return f"Error: argv is limited to {MAX_ARGV} items."
    name = argv[0]
    if name not in commands:
        allowed = ", ".join(commands) if commands else "none"
        return f"Error: {name!r} is not in the project's command allowlist ({allowed})."
    for arg in argv:
        if len(arg) > MAX_COMMAND_CHARS:
            return f"Error: one argument is longer than {MAX_COMMAND_CHARS} characters."
        if any(char in arg for char in ("\x00", "\n", "\r")):
            return "Error: arguments may not contain NUL or newlines."
    return None


def command_summary(argv: list[str]) -> str:
    return " ".join(argv)[:160]


SECRET_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".jks", ".keystore")


def is_secret_path(path: str) -> bool:
    name = os.path.basename(path).lower()
    if name == ".env":
        return True
    if name.startswith(".env.") and not name.endswith(".example"):
        return True
    if name in ("id_rsa", "id_ed25519", "id_ecdsa"):
        return True
    return name.endswith(SECRET_SUFFIXES)


def _write_preview(
    path: str,
    content: str,
    existing: dict[str, Any] | None,
) -> dict[str, Any]:
    """A text block for a new file, or a unified diff for a replacement."""
    clean = path.strip() or "?"
    if existing and isinstance(existing.get("content"), str):
        before = existing["content"]
        diff = difflib.unified_diff(
            before.splitlines(keepends=True),
            content.splitlines(keepends=True),
            fromfile=f"a/{clean}",
            tofile=f"b/{clean}",
        )
        patch = "".join(diff)
        if patch:
            return {
                "kind": "diff",
                "title": f"1 file changed · {clean}",
                "patch": patch,
            }
    return {
        "kind": "text",
        "title": f"Write {clean}",
        "body": content,
    }


def _clip_artifact(text: str) -> tuple[str, bool]:
    if len(text) <= MAX_ARTIFACT_CHARS:
        return text, False
    return text[:MAX_ARTIFACT_CHARS], True


def _format_bytes(value: Any) -> str:
    try:
        number = float(value or 0)
    except (TypeError, ValueError):
        return "?"
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if abs(number) < 1024 or unit == "TiB":
            return f"{number:.1f} {unit}" if unit != "B" else f"{int(number)} B"
        number /= 1024
    return f"{number:.1f} TiB"


def _format_duration(seconds: Any) -> str:
    try:
        total = int(float(seconds))
    except (TypeError, ValueError):
        return "?"
    days, rest = divmod(total, 86_400)
    hours, rest = divmod(rest, 3_600)
    minutes = rest // 60
    if days:
        return f"{days}d {hours}h {minutes}m"
    if hours:
        return f"{hours}h {minutes}m"
    return f"{minutes}m"


def _format_overview(data: dict[str, Any]) -> str:
    memory = data.get("memory") or {}
    load = data.get("load") or {}
    lines = [
        f"{data.get('hostname', '?')} · {data.get('os') or data.get('kernel', '?')}",
        f"kernel {data.get('kernel', '?')} · {data.get('arch', '?')}"
        + (" · container" if data.get("containerized") else ""),
        f"uptime {_format_duration(data.get('uptimeSeconds'))} · "
        f"{data.get('cpus', '?')} CPUs"
        + (f" · {data['cpuModel']}" if data.get("cpuModel") else ""),
        f"load {load.get('one', '?')} / {load.get('five', '?')} / "
        f"{load.get('fifteen', '?')}",
        f"memory {_format_bytes(memory.get('usedBytes'))} used of "
        f"{_format_bytes(memory.get('totalBytes'))} "
        f"({memory.get('usedPercent', '?')}%)"
        + (
            f" · swap {_format_bytes(memory.get('swapUsedBytes'))} of "
            f"{_format_bytes(memory.get('swapTotalBytes'))}"
            if memory.get("swapTotalBytes")
            else ""
        ),
        f"disk / {_format_bytes(data.get('diskFreeBytes'))} free of "
        f"{_format_bytes(data.get('diskTotalBytes'))}",
    ]
    return "\n".join(lines)


def _format_resources(data: dict[str, Any]) -> str:
    cpu = data.get("cpu") or {}
    memory = data.get("memory") or {}
    lines = [
        f"CPU {cpu.get('totalPercent', '?')}% total · "
        f"user {cpu.get('userPercent', '?')}% · "
        f"system {cpu.get('systemPercent', '?')}% · "
        f"wait {cpu.get('waitPercent', '?')}% · "
        f"idle {cpu.get('idlePercent', '?')}%",
    ]
    per_core = cpu.get("perCorePercent") or []
    if per_core:
        lines.append("cores: " + " ".join(f"{value:g}%" for value in per_core))
    lines.append(
        f"memory {_format_bytes(memory.get('usedBytes'))} used of "
        f"{_format_bytes(memory.get('totalBytes'))} "
        f"({memory.get('usedPercent', '?')}%) · "
        f"available {_format_bytes(memory.get('availableBytes'))}"
    )
    if memory.get("swapTotalBytes"):
        lines.append(
            f"swap {_format_bytes(memory.get('swapUsedBytes'))} used of "
            f"{_format_bytes(memory.get('swapTotalBytes'))}"
        )
    lines.append(f"uptime {_format_duration(data.get('uptimeSeconds'))}")
    for disk in data.get("disks") or []:
        lines.append(
            f"{disk.get('mount', '?')} ({disk.get('filesystem', '?')}, "
            f"{disk.get('device', '?')}): {_format_bytes(disk.get('usedBytes'))} "
            f"used of {_format_bytes(disk.get('totalBytes'))} "
            f"({disk.get('usedPercent', '?')}%), "
            f"{_format_bytes(disk.get('freeBytes'))} free"
        )
    for warning in data.get("warnings") or []:
        lines.append(f"warning: {warning}")
    return "\n".join(lines)


def _format_network(data: dict[str, Any]) -> str:
    lines = []
    for link in data.get("interfaces") or []:
        state = "up" if link.get("up") else "down"
        addresses = ", ".join(
            item.get("address", "") for item in link.get("addresses") or []
        )
        counters = ""
        if link.get("bytesRecv") or link.get("bytesSent"):
            counters = (
                f" · rx {_format_bytes(link.get('bytesRecv'))} "
                f"tx {_format_bytes(link.get('bytesSent'))}"
            )
        lines.append(
            f"{link.get('name', '?')} [{link.get('index', '?')}] {state} "
            f"mtu {link.get('mtu', '?')}"
            + (f" · {link['mac']}" if link.get("mac") else "")
            + (f" · {addresses}" if addresses else "")
            + counters
        )
    defaults = [route for route in data.get("routes") or [] if route.get("default")]
    if defaults:
        lines.append(
            "default route: "
            + ", ".join(
                f"{route.get('gateway') or '?'} via {route.get('interface', '?')}"
                for route in defaults
            )
        )
    if data.get("dns"):
        lines.append("dns: " + ", ".join(data["dns"]))
    return "\n".join(lines) or "No network interfaces were reported."


def _format_ports(data: dict[str, Any]) -> str:
    ports = data.get("ports") or []
    if not ports:
        return "No sockets were reported."
    lines = ["PROTO LOCAL STATE PROCESS"]
    for port in ports:
        owner = ""
        if port.get("process"):
            owner = f"{port['process']} (pid {port.get('pid', '?')}"
            owner += f", uid {port['user']})" if port.get("user") else ")"
        address = port.get("address", "?")
        if ":" in address and not address.startswith("0000:"):
            address = f"[{address}]"
        lines.append(
            f"{port.get('protocol', '?')} "
            f"{address}:{port.get('port', '?')} "
            f"{port.get('state', '?')} {owner or '-'}"
        )
    if data.get("truncated"):
        lines.append("… more ports were not shown")
    return "\n".join(lines)


def _format_processes(data: dict[str, Any]) -> str:
    processes = data.get("processes") or []
    if not processes:
        return "No processes were reported."
    lines = [f"Top {len(processes)} of {data.get('total', '?')} by {data.get('sort', 'rss')}:"]
    for process in processes:
        command = process.get("command") or process.get("name", "?")
        lines.append(
            f"pid {process.get('pid', '?')} · cpu {process.get('cpuPercent', 0)}% · "
            f"rss {_format_bytes(process.get('rssBytes'))} · "
            f"{process.get('state', '?')} · {command}"
        )
    return "\n".join(lines)


def _format_services(data: dict[str, Any]) -> str:
    units = data.get("units") or []
    if not units:
        return "No services were reported by systemd."
    lines = [f"{len(units)} services:"]
    for unit in units:
        lines.append(
            f"{unit.get('unit', '?')} · {unit.get('active', '?')}/"
            f"{unit.get('sub', '?')} · {unit.get('description', '')}"
        )
    return "\n".join(lines)


def _format_containers(data: dict[str, Any]) -> str:
    containers = data.get("containers") or []
    if not containers:
        return "No containers were found."
    lines = [f"{data.get('total', len(containers))} containers:"]
    for item in containers:
        ports = ", ".join(
            f"{port.get('publicPort') or ''}"
            + (":" if port.get("publicPort") else "")
            + f"{port.get('privatePort', '?')}/{port.get('type', '?')}"
            for port in item.get("ports") or []
        )
        detail = [
            item.get("name") or item.get("id", "?"),
            item.get("state", "?"),
        ]
        if item.get("health"):
            detail.append(item["health"])
        if item.get("status"):
            detail.append(item["status"])
        if item.get("composeProject"):
            detail.append(f"{item['composeProject']}/{item.get('composeService', '?')}")
        if item.get("image"):
            detail.append(item["image"])
        if ports:
            detail.append(ports)
        lines.append(" · ".join(str(part) for part in detail))
    return "\n".join(lines)


def _format_stats(data: Any) -> str:
    entries = data if isinstance(data, list) else [data]
    lines = []
    for item in entries:
        lines.append(
            f"{item.get('container', '?')} · cpu {item.get('cpuPercent', '?')}% · "
            f"memory {_format_bytes(item.get('memoryBytes'))} of "
            f"{_format_bytes(item.get('memoryLimit'))} "
            f"({item.get('memoryPercent', '?')}%) · "
            f"net rx {_format_bytes(item.get('networkRxBytes'))} "
            f"tx {_format_bytes(item.get('networkTxBytes'))} · "
            f"block read {_format_bytes(item.get('blockReadBytes'))} "
            f"write {_format_bytes(item.get('blockWriteBytes'))} · "
            f"pids {item.get('pids', '?')}"
        )
    return "\n".join(lines) or "No running containers were reported."


def _format_images(data: dict[str, Any]) -> str:
    images = data.get("images") or []
    if not images:
        return "No images were found."
    lines = [f"{data.get('total', len(images))} images:"]
    for image in images:
        tags = ", ".join(image.get("repoTags") or ["<none>"])
        lines.append(
            f"{tags} · {image.get('id', '?')} · "
            f"{_format_bytes(image.get('size'))} · "
            f"created {image.get('created', '?')}"
        )
    return "\n".join(lines)


def _format_networks(data: dict[str, Any]) -> str:
    networks = data.get("networks") or []
    if not networks:
        return "No Docker networks were found."
    lines = [f"{data.get('total', len(networks))} networks:"]
    for network in networks:
        subnets = ", ".join(network.get("subnets") or [])
        lines.append(
            f"{network.get('name', '?')} · {network.get('driver', '?')}/"
            f"{network.get('scope', '?')} · "
            f"{network.get('containers', 0)} containers"
            + (f" · {subnets}" if subnets else "")
            + (" · internal" if network.get("internal") else "")
        )
    return "\n".join(lines)


def _format_volumes(data: dict[str, Any]) -> str:
    volumes = data.get("volumes") or []
    if not volumes:
        return "No Docker volumes were found."
    lines = [f"{data.get('total', len(volumes))} volumes:"]
    for volume in volumes:
        lines.append(
            f"{volume.get('name', '?')} · {volume.get('driver', '?')} · "
            f"{volume.get('mountpoint', '?')}"
        )
    return "\n".join(lines)


def _format_inspect(data: dict[str, Any]) -> str:
    state = data.get("state") or {}
    restart = data.get("restart") or {}
    lines = [
        f"{data.get('name', '?')} ({data.get('id', '?')})",
        f"image {data.get('image', '?')} · created {data.get('created', '?')}",
        f"state {state.get('status', '?')}"
        + (" · running" if state.get("running") else "")
        + (f" · health {state['health']}" if state.get("health") else "")
        + (f" · exit {state.get('exitCode', 0)}" if state.get("exitCode") else "")
        + (f" · restarts {state['restartCount']}" if state.get("restartCount") else ""),
    ]
    if restart.get("name") and restart["name"] != "no":
        lines.append(
            f"restart policy {restart['name']}"
            + (
                f" (max {restart['maximumRetryCount']})"
                if restart.get("maximumRetryCount")
                else ""
            )
        )
    for mount in data.get("mounts") or []:
        lines.append(
            f"mount {mount.get('source') or '?'}:{mount.get('destination', '?')} "
            f"{mount.get('type', '?')}"
            + (" ro" if mount.get("readOnly") else "")
        )
    for network in data.get("networks") or []:
        lines.append(
            f"network {network.get('name', '?')}"
            + (f" · {network['ipAddress']}" if network.get("ipAddress") else "")
            + (f" · aliases {', '.join(network['aliases'])}" if network.get("aliases") else "")
        )
    if data.get("portBindings"):
        lines.append("port bindings: " + json.dumps(data["portBindings"], ensure_ascii=False))
    return "\n".join(lines)


def _format_logs(data: dict[str, Any]) -> str:
    header = (
        f"{data.get('container', '?')} logs · {data.get('lines', 0)} lines"
        + (" · truncated" if data.get("truncated") else "")
    )
    logs = data.get("logs") or ""
    return f"{header}\n{logs}" if logs else f"{header}\n(no log output)"


def build_workspace_tools(
    directory: str | None,
    permissions: dict[str, Any] | None = None,
    emit: Callable[[dict[str, Any]], None] | None = None,
    run_id: str | None = None,
    approve: ApprovalGate | None = None,
) -> list[ToolSpec]:
    """Create the tools bound to one project folder.

    `permissions` is the parsed `.rig/permissions.json`. Read tools follow the
    read block, `write_file` exists only with `write.workspace`, and
    `run_command` only when `exec.enabled` is true with a valid command list.
    A complete `ssh` block adds the same tools for one remote workspace, with
    its own write and exec switches. Returns an empty list when the project has
    no usable folder or no tool binary is available. `approve` gates every write
    and destructive call.
    """
    if not directory:
        return []

    workspace_read, external_read = read_permissions(permissions)
    workspace_write = write_permissions(permissions)
    commands = exec_commands(permissions)
    remote = ssh_target(permissions)
    infra_enabled, docker_enabled = infra_access(permissions)

    root = os.path.realpath(os.path.expanduser(directory))
    if not os.path.isdir(root):
        return []

    fs_binary = find_binary(TOOL_NAME)
    exec_binary = find_binary(EXEC_NAME) if commands else None
    ssh_binary = find_binary(SSH_NAME) if remote else None
    infra_binary = find_binary(INFRA_NAME) if infra_enabled else None
    docker_binary = find_binary(DOCKER_NAME) if docker_enabled else None
    if (
        fs_binary is None
        and exec_binary is None
        and ssh_binary is None
        and infra_binary is None
        and docker_binary is None
    ):
        return []

    specs: list[ToolSpec] = []

    async def gate(
        tool: str,
        risk: ToolRisk,
        args: dict[str, Any],
        summary: str,
        preview: dict[str, Any] | None,
    ) -> None:
        if risk == "read" or approve is None:
            return
        result = await approve(
            tool=tool,
            risk=risk,
            summary=summary,
            args=args,
            preview=preview,
        )
        if result.get("decision") != "allow":
            raise ToolException("The user denied this action.")

    def add(
        tool: BaseTool,
        risk: ToolRisk,
        summary: Callable[[dict[str, Any]], str],
        preview: Callable[[dict[str, Any]], dict[str, Any] | None],
    ) -> None:
        specs.append(
            ToolSpec(tool=tool, risk=risk, summary=summary, preview=preview)
        )

    if fs_binary is not None:

        async def list_directory(path: str = ".", depth: int = 1) -> str:
            """List files and folders in the project workspace."""
            data, error = await _run(
                fs_binary,
                root,
                "list",
                ["--depth", str(depth)],
                [path],
            )
            return error or _clip(_format_list(data or {}))

        async def read_file(path: str, offset: int = 1, limit: int = 400) -> str:
            """Read UTF-8 text from a file in the project workspace."""
            flags = [
                "--offset",
                str(offset),
                "--limit",
                str(limit),
                f"--allow-workspace={'true' if workspace_read else 'false'}",
            ]
            if external_read:
                flags.append("--allow-external")
            data, error = await _run(fs_binary, root, "read", flags, [path])
            return error or _clip(_format_read(data or {}))

        async def search_workspace(
            query: str,
            path: str = ".",
            glob: str | None = None,
            regex: bool = False,
            case_sensitive: bool = False,
        ) -> str:
            """Search text files in the project workspace."""
            flags = ["--max", "50"]
            if glob:
                flags.extend(["--glob", glob])
            if regex:
                flags.append("--regex")
            if case_sensitive:
                flags.append("--case-sensitive")
            data, error = await _run(
                fs_binary, root, "search", flags, [query, path]
            )
            return error or _clip(_format_search(data or {}))

        async def write_file(path: str, content: str) -> str:
            """Create or replace one UTF-8 file inside the workspace."""
            if len(content) > MAX_WRITE_CHARS:
                return f"Error: content is limited to {MAX_WRITE_CHARS} characters."
            if "\x00" in content:
                return "Error: content may not contain NUL bytes."
            if is_secret_path(path):
                return f"Error: {path} looks like a secret; refusing to write it."
            clean = os.path.normpath(path)
            if os.path.isabs(clean) or clean == ".." or clean.startswith(".." + os.sep):
                return "Error: the path must stay inside the project workspace."

            existing: dict[str, Any] | None = None
            if workspace_read:
                existing, _ = await _run(
                    fs_binary,
                    root,
                    "read",
                    [
                        "--offset",
                        "1",
                        "--limit",
                        "2000",
                        "--allow-workspace=true",
                    ],
                    [path],
                )
            preview = _write_preview(path, content, existing)
            await gate(
                "write_file",
                "write",
                {"path": path, "content": content},
                f"write_file {path}",
                preview,
            )

            data, error = await _run_write(fs_binary, root, path, content)
            if error:
                return error
            result = data or {}
            action = "Created" if result.get("created") else "Updated"
            return (
                f"{action} {result.get('path', path)} "
                f"({result.get('bytes', len(content.encode('utf-8')))} bytes)."
            )

        if workspace_read:
            add(
                StructuredTool.from_function(
                    coroutine=list_directory,
                    name="list_directory",
                    description=(
                        "List files and folders inside the project workspace. "
                        "Use it before asking the user what the project "
                        "contains. Paths are relative to the project root; "
                        "read-only."
                    ),
                    args_schema=ListDirectoryInput,
                ),
                "read",
                lambda args: "list_directory",
                lambda args: None,
            )

        if workspace_read or external_read:
            description = (
                "Read UTF-8 text from one file. Large files are read in line "
                "ranges. Read-only; secret files such as .env are refused."
            )
            if external_read:
                description += (
                    " External reads are allowed: the path may be absolute or "
                    "point outside the project root."
                )
            elif not workspace_read:
                description += " Only absolute paths outside the project work."
            add(
                StructuredTool.from_function(
                    coroutine=read_file,
                    name="read_file",
                    description=description,
                    args_schema=ReadFileInput,
                ),
                "read",
                lambda args: f"read_file {args.get('path', '?')}",
                lambda args: None,
            )

        if workspace_read:
            add(
                StructuredTool.from_function(
                    coroutine=search_workspace,
                    name="search_workspace",
                    description=(
                        "Search text files in the project workspace and return "
                        "matching lines with paths and line numbers. Read-only."
                    ),
                    args_schema=SearchWorkspaceInput,
                ),
                "read",
                lambda args: f"search_workspace {args.get('query', '?')}",
                lambda args: None,
            )

        if workspace_write:
            add(
                StructuredTool.from_function(
                    coroutine=write_file,
                    name="write_file",
                    description=(
                        "Create or replace one UTF-8 file inside the project "
                        "workspace. The user approves each write before it "
                        "runs. Parent folders must exist, and secret files or "
                        "paths outside the project are refused."
                    ),
                    args_schema=WriteFileInput,
                ),
                "write",
                lambda args: f"write_file {args.get('path', '?')}",
                lambda args: _write_preview(
                    str(args.get("path", "?")),
                    str(args.get("content", "")),
                    None,
                ),
            )

    if ssh_binary is not None and remote is not None:

        async def ssh_list_directory(path: str = ".", depth: int = 1) -> str:
            """List files and folders in the remote SSH workspace."""
            data, error = await _run_ssh(
                ssh_binary,
                remote,
                "list",
                ["--depth", str(depth)],
                [path],
            )
            return error or _clip(_format_list(data or {}))

        async def ssh_read_file(path: str, offset: int = 1, limit: int = 400) -> str:
            """Read UTF-8 text from one file on the remote SSH host."""
            data, error = await _run_ssh(
                ssh_binary,
                remote,
                "read",
                ["--offset", str(offset), "--limit", str(limit)],
                [path],
            )
            return error or _clip(_format_read(data or {}))

        async def ssh_search_workspace(
            query: str,
            path: str = ".",
            glob: str | None = None,
            regex: bool = False,
            case_sensitive: bool = False,
        ) -> str:
            """Search text files in the remote SSH workspace."""
            flags = ["--max", "50"]
            if glob:
                flags.extend(["--glob", glob])
            if regex:
                flags.append("--regex")
            if case_sensitive:
                flags.append("--case-sensitive")
            data, error = await _run_ssh(
                ssh_binary, remote, "search", flags, [query, path]
            )
            return error or _clip(_format_search(data or {}))

        async def ssh_write_file(path: str, content: str) -> str:
            """Create or replace one UTF-8 file on the remote SSH host."""
            if len(content) > MAX_WRITE_CHARS:
                return f"Error: content is limited to {MAX_WRITE_CHARS} characters."
            if "\x00" in content:
                return "Error: content may not contain NUL bytes."
            if is_secret_path(path):
                return f"Error: {path} looks like a secret; refusing to write it."
            clean = os.path.normpath(path)
            if os.path.isabs(clean) or clean == ".." or clean.startswith(".." + os.sep):
                return "Error: the path must stay inside the remote workspace."

            existing: dict[str, Any] | None = None
            existing, _ = await _run_ssh(
                ssh_binary,
                remote,
                "read",
                ["--offset", "1", "--limit", "2000"],
                [path],
            )
            preview = _write_preview(path, content, existing)
            await gate(
                "ssh_write_file",
                "write",
                {"path": path, "content": content, "host": remote["host"]},
                f"ssh_write_file {remote['user']}@{remote['host']}:{path}",
                preview,
            )

            data, error = await _run_ssh_write(ssh_binary, remote, path, content)
            if error:
                return error
            result = data or {}
            action = "Created" if result.get("created") else "Updated"
            return (
                f"{action} {remote['user']}@{remote['host']}:"
                f"{result.get('path', path)} "
                f"({result.get('bytes', len(content.encode('utf-8')))} bytes)."
            )

        add(
            StructuredTool.from_function(
                coroutine=ssh_list_directory,
                name="ssh_list_directory",
                description=(
                    "List files and folders inside the configured remote "
                    "workspace over SSH. Read-only; paths are relative to the "
                    "remote workspace."
                ),
                args_schema=ListDirectoryInput,
            ),
            "read",
            lambda args: f"ssh_list_directory {remote['host']}",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=ssh_read_file,
                name="ssh_read_file",
                description=(
                    "Read UTF-8 text from one file on the configured remote "
                    "host over SSH. Read-only; secret files are refused."
                ),
                args_schema=ReadFileInput,
            ),
            "read",
            lambda args: f"ssh_read_file {remote['host']}:{args.get('path', '?')}",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=ssh_search_workspace,
                name="ssh_search_workspace",
                description=(
                    "Search text files in the configured remote workspace over "
                    "SSH and return matching lines with paths and line numbers. "
                    "Read-only."
                ),
                args_schema=SearchWorkspaceInput,
            ),
            "read",
            lambda args: f"ssh_search_workspace {remote['host']}:{args.get('query', '?')}",
            lambda args: None,
        )

        if remote.get("write"):
            add(
                StructuredTool.from_function(
                    coroutine=ssh_write_file,
                    name="ssh_write_file",
                    description=(
                        "Create or replace one UTF-8 file on the configured "
                        "remote host over SSH. The user approves each remote "
                        "write before it runs; paths outside the remote "
                        "workspace and secret files are refused."
                    ),
                    args_schema=WriteFileInput,
                ),
                "write",
                lambda args: f"ssh_write_file {remote['host']}:{args.get('path', '?')}",
                lambda args: _write_preview(
                    str(args.get("path", "?")),
                    str(args.get("content", "")),
                    None,
                ),
            )

        if remote.get("exec") and commands:

            async def ssh_run_command(
                argv: list[str], timeout_seconds: int = 60
            ) -> str:
                """Run one allowlisted command on the remote SSH host."""
                problem = validate_argv(argv, commands)
                if problem:
                    return problem

                summary = command_summary(argv)
                await gate(
                    "ssh_run_command",
                    "destructive",
                    {
                        "argv": argv,
                        "timeout_seconds": timeout_seconds,
                        "host": remote["host"],
                    },
                    f"ssh_run_command {remote['user']}@{remote['host']}: {summary}",
                    {
                        "kind": "text",
                        "title": f"Remote command on {remote['host']}",
                        "body": f"$ {summary}",
                    },
                )

                artifact_id = str(uuid.uuid4())
                stdout_parts: list[str] = []
                stderr_parts: list[str] = []
                exit_info: dict[str, Any] | None = None

                process = await asyncio.create_subprocess_exec(
                    str(ssh_binary),
                    "run",
                    *_ssh_flags(remote),
                    "--allow",
                    ",".join(commands),
                    "--timeout",
                    f"{timeout_seconds}s",
                    "--max-bytes",
                    str(MAX_ARTIFACT_CHARS),
                    "--stream",
                    "--",
                    *argv,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    limit=1 << 20,
                )

                try:
                    assert process.stdout is not None
                    while True:
                        line = await process.stdout.readline()
                        if not line:
                            break
                        try:
                            event = json.loads(line.decode("utf-8", "replace"))
                        except json.JSONDecodeError:
                            continue
                        kind = event.get("type")
                        if kind == "output":
                            delta = str(event.get("data", ""))
                            stream_name = (
                                "stderr"
                                if event.get("stream") == "stderr"
                                else "stdout"
                            )
                            target = (
                                stderr_parts
                                if stream_name == "stderr"
                                else stdout_parts
                            )
                            if sum(len(part) for part in target) < MAX_ARTIFACT_CHARS:
                                target.append(delta)
                            if emit is not None:
                                emit(
                                    {
                                        "type": "tool_output",
                                        "name": "ssh_run_command",
                                        "stream": stream_name,
                                        "delta": delta,
                                    }
                                )
                        elif kind == "exit":
                            exit_info = event

                    assert process.stderr is not None
                    service_error = (
                        await process.stderr.read()
                    ).decode("utf-8", "replace").strip()
                    await process.wait()
                finally:
                    if process.returncode is None:
                        process.kill()
                        await process.wait()

                stdout_text, stdout_truncated = _clip_artifact(
                    "".join(stdout_parts)
                )
                stderr_text, stderr_truncated = _clip_artifact(
                    "".join(stderr_parts)
                )
                truncated = stdout_truncated or stderr_truncated

                if exit_info is None:
                    detail = service_error or "rig-ssh produced no exit line."
                    return f"Error: could not run {summary} on {remote['host']}: {detail}"

                exit_code = int(exit_info.get("exitCode", 0))
                timed_out = bool(exit_info.get("timedOut"))
                duration = int(exit_info.get("durationMs", 0))
                truncated = truncated or bool(exit_info.get("truncated"))

                if stdout_text or stderr_text:
                    content, clipped = _clip_artifact(
                        "\n".join(
                            part
                            for part in (
                                stdout_text,
                                f"[stderr]\n{stderr_text}" if stderr_text else "",
                            )
                            if part
                        )
                    )
                    truncated = truncated or clipped
                    if emit is not None and run_id:
                        emit(
                            {
                                "type": "artifact",
                                "artifact": {
                                    "id": artifact_id,
                                    "runId": run_id,
                                    "kind": "command_output",
                                    "title": (
                                        f"ssh_run_command on {remote['host']}: "
                                        f"{summary}"
                                    ),
                                    "content": content,
                                    "truncated": truncated,
                                    "createdAt": int(time.time() * 1000),
                                },
                            }
                        )

                header = [
                    f"$ {remote['user']}@{remote['host']}: {summary}",
                    f"exit {exit_code} · {duration} ms"
                    + (" · timed out" if timed_out else "")
                    + (" · output truncated" if truncated else ""),
                ]
                if stdout_text or stderr_text:
                    header.append(f"Full output saved to artifact {artifact_id}.")
                body = []
                if stdout_text:
                    body.append(_clip(stdout_text))
                if stderr_text:
                    body.append("[stderr]\n" + _clip(stderr_text))
                if not body:
                    body.append("(no output)")
                return "\n".join(header + body)

            add(
                StructuredTool.from_function(
                    coroutine=ssh_run_command,
                    name="ssh_run_command",
                    description=(
                        "Run one command from the project allowlist on the "
                        "configured remote SSH host. Pass argv as separate "
                        "strings, never a shell line. There is no stdin or PTY; "
                        "the working directory is the remote workspace. The "
                        "user approves each remote command before it runs."
                    ),
                    args_schema=RunCommandInput,
                ),
                "destructive",
                lambda args: (
                    f"ssh_run_command {remote['host']} "
                    f"{command_summary([str(item) for item in args.get('argv', [])])}"
                ),
                lambda args: {
                    "kind": "text",
                    "title": f"Remote command on {remote['host']}",
                    "body": "$ "
                    + command_summary(
                        [str(item) for item in args.get("argv", [])]
                    ),
                },
            )

    if exec_binary is not None and commands:

        async def run_command(
            argv: list[str], timeout_seconds: int = 60
        ) -> str:
            """Run one allowlisted command without a shell."""
            problem = validate_argv(argv, commands)
            if problem:
                return problem

            await gate(
                "run_command",
                "destructive",
                {"argv": argv, "timeout_seconds": timeout_seconds},
                f"run_command {command_summary(argv)}",
                {
                    "kind": "text",
                    "title": "Command",
                    "body": f"$ {command_summary(argv)}",
                },
            )

            artifact_id = str(uuid.uuid4())
            stdout_parts: list[str] = []
            stderr_parts: list[str] = []
            exit_info: dict[str, Any] | None = None

            process = await asyncio.create_subprocess_exec(
                str(exec_binary),
                "run",
                "--root",
                root,
                "--allow",
                ",".join(commands),
                "--timeout",
                f"{timeout_seconds}s",
                "--max-bytes",
                str(MAX_ARTIFACT_CHARS),
                "--stream",
                "--",
                *argv,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=root,
                limit=1 << 20,
            )

            try:
                assert process.stdout is not None
                while True:
                    line = await process.stdout.readline()
                    if not line:
                        break
                    try:
                        event = json.loads(line.decode("utf-8", "replace"))
                    except json.JSONDecodeError:
                        continue
                    kind = event.get("type")
                    if kind == "output":
                        delta = str(event.get("data", ""))
                        stream_name = (
                            "stderr" if event.get("stream") == "stderr" else "stdout"
                        )
                        target = (
                            stderr_parts if stream_name == "stderr" else stdout_parts
                        )
                        if sum(len(part) for part in target) < MAX_ARTIFACT_CHARS:
                            target.append(delta)
                        if emit is not None:
                            emit(
                                {
                                    "type": "tool_output",
                                    "name": "run_command",
                                    "stream": stream_name,
                                    "delta": delta,
                                }
                            )
                    elif kind == "exit":
                        exit_info = event

                assert process.stderr is not None
                service_error = (
                    await process.stderr.read()
                ).decode("utf-8", "replace").strip()
                await process.wait()
            finally:
                if process.returncode is None:
                    process.kill()
                    await process.wait()

            stdout_text, stdout_truncated = _clip_artifact("".join(stdout_parts))
            stderr_text, stderr_truncated = _clip_artifact("".join(stderr_parts))
            truncated = stdout_truncated or stderr_truncated

            if exit_info is None:
                detail = service_error or "rig-exec produced no exit line."
                return f"Error: could not run {command_summary(argv)}: {detail}"

            exit_code = int(exit_info.get("exitCode", 0))
            timed_out = bool(exit_info.get("timedOut"))
            duration = int(exit_info.get("durationMs", 0))
            truncated = truncated or bool(exit_info.get("truncated"))

            if stdout_text or stderr_text:
                content, clipped = _clip_artifact(
                    "\n".join(
                        part
                        for part in (
                            stdout_text,
                            f"[stderr]\n{stderr_text}" if stderr_text else "",
                        )
                        if part
                    )
                )
                truncated = truncated or clipped
                if emit is not None and run_id:
                    emit(
                        {
                            "type": "artifact",
                            "artifact": {
                                "id": artifact_id,
                                "runId": run_id,
                                "kind": "command_output",
                                "title": f"run_command: {command_summary(argv)}",
                                "content": content,
                                "truncated": truncated,
                                "createdAt": int(time.time() * 1000),
                            },
                        }
                    )

            header = [
                f"$ {command_summary(argv)}",
                f"exit {exit_code} · {duration} ms"
                + (" · timed out" if timed_out else "")
                + (" · output truncated" if truncated else ""),
            ]
            if stdout_text or stderr_text:
                header.append(f"Full output saved to artifact {artifact_id}.")
            body = []
            if stdout_text:
                body.append(_clip(stdout_text))
            if stderr_text:
                body.append("[stderr]\n" + _clip(stderr_text))
            if not body:
                body.append("(no output)")
            return "\n".join(header + body)

        add(
            StructuredTool.from_function(
                coroutine=run_command,
                name="run_command",
                description=(
                    "Run one command from the project's allowlist. Pass argv "
                    "as separate strings, never a shell line. There is no "
                    "shell, no stdin and no PTY; the working directory is the "
                    "project root. The user approves each command before it "
                    "runs, and the output is streamed and saved as a run "
                    "artifact. Use it for git status, docker ps, kubectl get, "
                    "terraform plan and similar checks."
                ),
                args_schema=RunCommandInput,
            ),
            "destructive",
            lambda args: f"run_command {command_summary([str(item) for item in args.get('argv', [])])}",
            lambda args: {
                "kind": "text",
                "title": "Command",
                "body": "$ "
                + command_summary([str(item) for item in args.get("argv", [])]),
            },
        )

    if infra_binary is not None:

        async def infra_overview() -> str:
            """Report hostname, OS, CPU and memory of the local host."""
            data, error = await _run_host(
                infra_binary, INFRA_NAME, "overview", [], []
            )
            return error or _clip(_format_overview(data or {}))

        async def infra_resources() -> str:
            """Report live CPU, memory and disk usage on the local host."""
            data, error = await _run_host(
                infra_binary, INFRA_NAME, "resources", [], []
            )
            return error or _clip(_format_resources(data or {}))

        async def infra_network() -> str:
            """List local network interfaces, addresses, routes and DNS."""
            data, error = await _run_host(
                infra_binary, INFRA_NAME, "network", [], []
            )
            return error or _clip(_format_network(data or {}))

        async def infra_ports(max: int = 200) -> str:
            """List listening sockets and the processes that own them."""
            data, error = await _run_host(
                infra_binary,
                INFRA_NAME,
                "ports",
                ["--max", str(max)],
                [],
            )
            return error or _clip(_format_ports(data or {}))

        async def infra_processes(limit: int = 15, sort: str = "rss") -> str:
            """Show the top local processes by memory or CPU time."""
            data, error = await _run_host(
                infra_binary,
                INFRA_NAME,
                "processes",
                ["--limit", str(limit), "--sort", sort],
                [],
            )
            return error or _clip(_format_processes(data or {}))

        async def infra_services() -> str:
            """List systemd services and their state on the local host."""
            data, error = await _run_host(
                infra_binary, INFRA_NAME, "services", [], []
            )
            return error or _clip(_format_services(data or {}))

        add(
            StructuredTool.from_function(
                coroutine=infra_overview,
                name="infra_overview",
                description=(
                    "Read-only summary of the machine where the agent runs: "
                    "hostname, OS, kernel, uptime, CPU count and model, load "
                    "and memory. Use it before asking the user about the host."
                ),
            ),
            "read",
            lambda args: "infra_overview",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=infra_resources,
                name="infra_resources",
                description=(
                    "Read-only live resource check: CPU usage overall and per "
                    "core, memory, swap, uptime, load and mounted disks with "
                    "free space."
                ),
            ),
            "read",
            lambda args: "infra_resources",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=infra_network,
                name="infra_network",
                description=(
                    "Read-only network inventory: interfaces, MAC and IP "
                    "addresses, traffic counters, routes and DNS servers."
                ),
            ),
            "read",
            lambda args: "infra_network",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=infra_ports,
                name="infra_ports",
                description=(
                    "Read-only listening ports: protocol, address, state and "
                    "the owning process and user when the OS allows it."
                ),
                args_schema=PortListInput,
            ),
            "read",
            lambda args: "infra_ports",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=infra_processes,
                name="infra_processes",
                description=(
                    "Read-only process list: top processes by resident memory "
                    "or CPU time, with pid, user, state and command line."
                ),
                args_schema=ProcessListInput,
            ),
            "read",
            lambda args: "infra_processes",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=infra_services,
                name="infra_services",
                description=(
                    "Read-only systemd service list: unit name, load, active "
                    "and sub state, and description. Fails cleanly when the "
                    "host does not use systemd."
                ),
            ),
            "read",
            lambda args: "infra_services",
            lambda args: None,
        )

    if docker_binary is not None:

        async def docker_overview() -> str:
            """Report Docker daemon version and container counts."""
            data, error = await _run_host(
                docker_binary, DOCKER_NAME, "overview", [], []
            )
            if error:
                return error
            result = data or {}
            return (
                f"Docker {result.get('serverVersion', '?')} "
                f"(API {result.get('apiVersion', '?')}) on "
                f"{result.get('operatingSystem') or result.get('socket', '?')} · "
                f"{result.get('containersRunning', 0)} running, "
                f"{result.get('containersPaused', 0)} paused, "
                f"{result.get('containersStopped', 0)} stopped · "
                f"{result.get('images', 0)} images · "
                f"{result.get('cpus', '?')} CPUs · "
                f"{_format_bytes(result.get('memoryTotalBytes'))} memory"
            )

        async def docker_containers(
            all: bool = True,
            project: str | None = None,
            limit: int = 100,
        ) -> str:
            """List Docker containers with state, health, image and ports."""
            flags = ["--limit", str(limit)]
            if all:
                flags.append("--all")
            if project:
                flags.extend(["--project", project])
            data, error = await _run_host(
                docker_binary, DOCKER_NAME, "containers", flags, []
            )
            return error or _clip(_format_containers(data or {}))

        async def docker_inspect(container: str) -> str:
            """Show one container's state, mounts, networks and port bindings."""
            data, error = await _run_host(
                docker_binary, DOCKER_NAME, "inspect", [], [container]
            )
            return error or _clip(_format_inspect(data or {}))

        async def docker_logs(
            container: str,
            tail: int = 200,
            timestamps: bool = False,
        ) -> str:
            """Read the last log lines of one container."""
            flags = ["--tail", str(tail)]
            if timestamps:
                flags.append("--timestamps")
            data, error = await _run_host(
                docker_binary, DOCKER_NAME, "logs", flags, [container]
            )
            return error or _clip(_format_logs(data or {}))

        async def docker_stats(container: str | None = None) -> str:
            """Snapshot CPU, memory, network and block I/O of containers."""
            positional = [container] if container else []
            data, error = await _run_host(
                docker_binary, DOCKER_NAME, "stats", [], positional
            )
            return error or _clip(_format_stats(data))

        async def docker_images(limit: int = 100) -> str:
            """List local Docker images with tags, size and age."""
            data, error = await _run_host(
                docker_binary,
                DOCKER_NAME,
                "images",
                ["--limit", str(limit)],
                [],
            )
            return error or _clip(_format_images(data or {}))

        async def docker_networks() -> str:
            """List Docker networks with driver, scope and subnets."""
            data, error = await _run_host(
                docker_binary, DOCKER_NAME, "networks", [], []
            )
            return error or _clip(_format_networks(data or {}))

        async def docker_volumes() -> str:
            """List Docker volumes with driver and mountpoint."""
            data, error = await _run_host(
                docker_binary, DOCKER_NAME, "volumes", [], []
            )
            return error or _clip(_format_volumes(data or {}))

        add(
            StructuredTool.from_function(
                coroutine=docker_overview,
                name="docker_overview",
                description=(
                    "Read-only Docker daemon summary: version, container "
                    "counts, images, CPU and memory. Use it to check whether "
                    "Docker is reachable before other docker tools."
                ),
            ),
            "read",
            lambda args: "docker_overview",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=docker_containers,
                name="docker_containers",
                description=(
                    "Read-only Docker container list with state, health, "
                    "image, Compose project/service and published ports. "
                    "Stopped containers are included by default; filter by "
                    "Compose project when the user names a stack."
                ),
                args_schema=ContainerListInput,
            ),
            "read",
            lambda args: "docker_containers",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=docker_inspect,
                name="docker_inspect",
                description=(
                    "Read-only details of one Docker container: state, exit "
                    "code, restart count, restart policy, mounts, networks and "
                    "port bindings. Environment variables are deliberately "
                    "omitted."
                ),
                args_schema=ContainerRefInput,
            ),
            "read",
            lambda args: f"docker_inspect {args.get('container', '?')}",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=docker_logs,
                name="docker_logs",
                description=(
                    "Read-only tail of one Docker container's logs. Logs can "
                    "contain secrets or personal data; quote only the lines "
                    "needed to answer the question."
                ),
                args_schema=ContainerLogsInput,
            ),
            "read",
            lambda args: f"docker_logs {args.get('container', '?')}",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=docker_stats,
                name="docker_stats",
                description=(
                    "Read-only one-shot resource snapshot for one container, "
                    "or every running container when none is named: CPU, "
                    "memory, network and block I/O."
                ),
                args_schema=ContainerStatsInput,
            ),
            "read",
            lambda args: "docker_stats",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=docker_images,
                name="docker_images",
                description=(
                    "Read-only local Docker image list with repository tags, "
                    "size and creation time."
                ),
                args_schema=ImageListInput,
            ),
            "read",
            lambda args: "docker_images",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=docker_networks,
                name="docker_networks",
                description=(
                    "Read-only Docker network list with driver, scope, subnets "
                    "and attached container counts."
                ),
            ),
            "read",
            lambda args: "docker_networks",
            lambda args: None,
        )
        add(
            StructuredTool.from_function(
                coroutine=docker_volumes,
                name="docker_volumes",
                description=(
                    "Read-only Docker volume list with driver and mountpoint."
                ),
            ),
            "read",
            lambda args: "docker_volumes",
            lambda args: None,
        )

    return specs
    """Whether the project opted in to workspace writes; default false."""
    if not isinstance(permissions, dict):
        return False
    block = permissions.get("write")
    if not isinstance(block, dict):
        return False
    return block.get("workspace") is True


def write_permissions(permissions: dict[str, Any] | None) -> bool:
    """Whether the project opted in to workspace writes; default false."""
    if not isinstance(permissions, dict):
        return False
    block = permissions.get("write")
    if not isinstance(block, dict):
        return False
    return block.get("workspace") is True


def read_permissions(
    permissions: dict[str, Any] | None,
) -> tuple[bool, bool]:
    """Workspace and external read flags, with safe defaults.

    The desktop validates the file, but the service must not widen access on a
    malformed payload: a missing flag means the old, restricted behaviour.
    """
    if not isinstance(permissions, dict):
        return True, False
    read = permissions.get("read")
    if not isinstance(read, dict):
        return True, False
    workspace = read.get("workspace", True)
    external = read.get("external", False)
    return (
        workspace if isinstance(workspace, bool) else True,
        external if isinstance(external, bool) else False,
    )
