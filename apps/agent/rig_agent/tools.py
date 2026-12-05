"""Read-only workspace tools for the Rig agent.

The tools are thin async wrappers around `bin/rig-fs`, a small Go binary. The
binary owns path validation and file access; this module only binds it to the
project folder and formats its JSON for the model. A project without a folder,
or a checkout without a built binary, simply gets no tools.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
from pathlib import Path
from typing import Any

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field

from .config import PROJECT_DIR

TOOL_NAME = "rig-fs"
DEFAULT_TIMEOUT = 15.0
MAX_OUTPUT_CHARS = 24_000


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


def find_binary() -> Path | None:
    """Locate `rig-fs` in the repository checkout or on PATH."""
    override = os.getenv("RIG_FS_BINARY", "").strip()
    if override:
        binary = Path(override).expanduser()
        if binary.is_file() and os.access(binary, os.X_OK):
            return binary
        return None

    candidates = [
        PROJECT_DIR / "bin" / TOOL_NAME,
        Path(__file__).resolve().parent.parent / "bin" / TOOL_NAME,
    ]
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate

    found = shutil.which(TOOL_NAME)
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


def build_workspace_tools(
    directory: str | None,
    permissions: dict[str, Any] | None = None,
) -> list[BaseTool]:
    """Create the read-only tools bound to one project folder.

    `permissions` is the parsed `.rig/permissions.json`. Workspace reads off
    removes the listing and search tools; external reads on lets `read_file`
    follow absolute paths outside the root. Returns an empty list when the
    project has no usable folder or the Go binary has not been built.
    """
    if not directory:
        return []

    workspace_read, external_read = read_permissions(permissions)

    root = os.path.realpath(os.path.expanduser(directory))
    if not os.path.isdir(root):
        return []

    binary = find_binary()
    if binary is None:
        return []

    async def list_directory(path: str = ".", depth: int = 1) -> str:
        """List files and folders in the project workspace."""
        data, error = await _run(
            binary,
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
        data, error = await _run(binary, root, "read", flags, [path])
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
        data, error = await _run(binary, root, "search", flags, [query, path])
        return error or _clip(_format_search(data or {}))

    tools: list[BaseTool] = []

    if workspace_read:
        tools.append(
            StructuredTool.from_function(
                coroutine=list_directory,
                name="list_directory",
                description=(
                    "List files and folders inside the project workspace. Use "
                    "it before asking the user what the project contains. Paths "
                    "are relative to the project root; read-only."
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
