"""Workspace tools for the Rig agent.

Reads wrap `bin/rig-fs`, a small Go binary that owns path validation and file
access. Commands wrap `bin/rig-exec`, which runs one allowlisted binary without
a shell. This module only binds the binaries to the project folder, validates
the agent-side permissions and formats JSON/NDJSON for the model. A project
without a folder, or a checkout without a built binary, simply gets no tools.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field

from .config import PROJECT_DIR

TOOL_NAME = "rig-fs"
EXEC_NAME = "rig-exec"
DEFAULT_TIMEOUT = 15.0
MAX_OUTPUT_CHARS = 24_000
MAX_ARTIFACT_CHARS = 256_000
MAX_COMMAND_CHARS = 512
MAX_ARGV = 32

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


def find_binary(name: str = TOOL_NAME) -> Path | None:
    """Locate a Rig tool binary in the repository checkout or on PATH."""
    env_name = "RIG_EXEC_BINARY" if name == EXEC_NAME else "RIG_FS_BINARY"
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


def _clip_artifact(text: str) -> tuple[str, bool]:
    if len(text) <= MAX_ARTIFACT_CHARS:
        return text, False
    return text[:MAX_ARTIFACT_CHARS], True


def build_workspace_tools(
    directory: str | None,
    permissions: dict[str, Any] | None = None,
    emit: Callable[[dict[str, Any]], None] | None = None,
    run_id: str | None = None,
) -> list[BaseTool]:
    """Create the tools bound to one project folder.

    `permissions` is the parsed `.rig/permissions.json`. Read tools follow the
    read block; `run_command` exists only when `exec.enabled` is true, the
    command list is valid and `bin/rig-exec` is built. Returns an empty list
    when the project has no usable folder or no tool binary is available.
    """
    if not directory:
        return []

    workspace_read, external_read = read_permissions(permissions)
    commands = exec_commands(permissions)

    root = os.path.realpath(os.path.expanduser(directory))
    if not os.path.isdir(root):
        return []

    fs_binary = find_binary(TOOL_NAME)
    exec_binary = find_binary(EXEC_NAME) if commands else None
    if fs_binary is None and exec_binary is None:
        return []

    tools: list[BaseTool] = []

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

        if workspace_read:
            tools.append(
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
                )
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
            tools.append(
                StructuredTool.from_function(
                    coroutine=read_file,
                    name="read_file",
                    description=description,
                    args_schema=ReadFileInput,
                )
            )

        if workspace_read:
            tools.append(
                StructuredTool.from_function(
                    coroutine=search_workspace,
                    name="search_workspace",
                    description=(
                        "Search text files in the project workspace and return "
                        "matching lines with paths and line numbers. Read-only."
                    ),
                    args_schema=SearchWorkspaceInput,
                )
            )

    if exec_binary is not None and commands:

        async def run_command(
            argv: list[str], timeout_seconds: int = 60
        ) -> str:
            """Run one allowlisted command without a shell."""
            problem = validate_argv(argv, commands)
            if problem:
                return problem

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

        tools.append(
            StructuredTool.from_function(
                coroutine=run_command,
                name="run_command",
                description=(
                    "Run one command from the project's allowlist. Pass argv "
                    "as separate strings, never a shell line. There is no "
                    "shell, no stdin and no PTY; the working directory is the "
                    "project root. The output is streamed and saved as a run "
                    "artifact. Use it for git status, docker ps, kubectl get, "
                    "terraform plan and similar checks."
                ),
                args_schema=RunCommandInput,
            )
        )

    return tools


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
