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

    root = os.path.realpath(os.path.expanduser(directory))
    if not os.path.isdir(root):
        return []

    fs_binary = find_binary(TOOL_NAME)
    exec_binary = find_binary(EXEC_NAME) if commands else None
    ssh_binary = find_binary(SSH_NAME) if remote else None
    if fs_binary is None and exec_binary is None and ssh_binary is None:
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

    return specs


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
