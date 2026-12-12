"""Metric tile tool for the Rig agent.

Headline numbers read better as a row of small cards than as a chart: an
availability percentage, a ready-node count, a workload total and a spend
figure. The model supplies preformatted values; the tool validates the shape
and emits a `stats` event, so the desktop draws the tiles with its own
components and the Overview page can show the same saved group.

`read_stats` returns the saved groups as JSON. The desktop loads them before
every run and the prompt carries a compact summary, so the agent can answer
from the existing baseline without redrawing the tiles.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Annotated, Any, Literal

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field, StringConstraints

STATS_TOOL_NAME = "render_stats"
READ_STATS_TOOL_NAME = "read_stats"

MAX_ITEMS = 8

StatLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]
StatValue = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24)
]
StatHint = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
StatChange = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24)
]
StatsTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]


class StatItem(BaseModel):
    """One headline metric tile."""

    label: StatLabel = Field(
        description="Short metric name, for example 'Availability' or 'Spend'."
    )
    value: StatValue = Field(
        description="Preformatted value with its unit, for example '99.98%', "
        "'12 / 12' or '$18.4k'."
    )
    hint: StatHint | None = Field(
        default=None,
        description="Optional context line, for example 'Last 30 days'.",
    )
    trend: Literal["up", "down", "flat"] | None = Field(
        default=None,
        description="Optional direction of the change.",
    )
    change: StatChange | None = Field(
        default=None,
        description="Optional change label shown beside the trend, for example '6.2%'.",
    )


class RenderStatsInput(BaseModel):
    """Arguments of the metric tile tool."""

    title: StatsTitle | None = Field(
        default=None,
        description="Optional group title shown above the tiles.",
    )
    items: list[StatItem] = Field(
        min_length=1,
        max_length=MAX_ITEMS,
        description="One to eight metric tiles.",
    )
    description: str | None = Field(
        default=None,
        max_length=500,
        description="Optional accessible description; the client generates one.",
    )


def stats_spec(payload: RenderStatsInput) -> dict[str, Any]:
    """The wire shape shared with the desktop and the API."""
    spec: dict[str, Any] = {
        "items": [
            {
                key: value
                for key, value in {
                    "label": item.label,
                    "value": item.value,
                    "hint": item.hint,
                    "trend": item.trend,
                    "change": item.change,
                }.items()
                if value is not None
            }
            for item in payload.items
        ],
    }
    if payload.title:
        spec["title"] = payload.title
    description = (payload.description or "").strip()
    if description:
        spec["description"] = description
    return spec


def stats_summary(spec: dict[str, Any]) -> str:
    """One line the model can read back after the call."""
    count = len(spec.get("items", []))
    noun = "tile" if count == 1 else "tiles"
    title = spec.get("title")
    name = f' "{title}"' if title else ""
    return (
        f"Rendered {count} metric {noun}{name}. The tiles appear in the reply "
        "and on the project Overview."
    )


class ReadStatsInput(BaseModel):
    """Arguments of the metric tile read tool."""

    title: str | None = Field(
        default=None,
        max_length=120,
        description="Optional case-insensitive part of a title to narrow the list.",
    )
    limit: int = Field(
        default=5,
        ge=1,
        le=12,
        description="How many saved tile groups to return, newest first.",
    )


class StatsLibrary:
    """Metric tile groups saved for the project, newest first."""

    def __init__(self, existing: list[dict[str, Any]] | None = None) -> None:
        self._groups = [group for group in (existing or []) if group]

    def add(self, spec: dict[str, Any]) -> None:
        self._groups.insert(0, spec)

    def find(self, title: str | None, limit: int) -> list[dict[str, Any]]:
        needle = (title or "").strip().lower()
        matches = [
            group
            for group in self._groups
            if not needle or needle in str(group.get("title", "")).lower()
        ]
        return matches[:limit]

    def __len__(self) -> int:
        return len(self._groups)


def build_stats_tools(
    emit: Callable[[dict[str, Any]], None] | None = None,
    existing: list[dict[str, Any]] | None = None,
) -> tuple[BaseTool, BaseTool]:
    """Bind the metric tile writer and reader to one run."""
    library = StatsLibrary(existing)

    async def render_stats(
        items: list[StatItem],
        title: str | None = None,
        description: str | None = None,
    ) -> str:
        payload = RenderStatsInput(
            title=title,
            items=items,
            description=description,
        )
        spec = stats_spec(payload)
        library.add(spec)
        if emit is not None:
            emit({"type": "stats", "stats": spec})
        return stats_summary(spec)

    async def read_stats(
        title: str | None = None,
        limit: int = 5,
    ) -> str:
        payload = ReadStatsInput(title=title, limit=limit)
        found = library.find(payload.title, payload.limit)
        if not found:
            return json.dumps(
                {
                    "count": 0,
                    "saved": len(library),
                    "stats": [],
                    "note": "No saved metric tiles match this project yet.",
                },
                ensure_ascii=False,
            )
        return json.dumps(
            {"count": len(found), "saved": len(library), "stats": found},
            ensure_ascii=False,
        )

    render_tool = StructuredTool.from_function(
        coroutine=render_stats,
        name=STATS_TOOL_NAME,
        description=(
            "Show a row of headline metric tiles in the reply and save them to "
            "the project Overview. Use it for a small set of key numbers, for "
            "example availability, ready nodes, running workloads and monthly "
            "spend. Values must come from tool output, the user's message or "
            "the project context; never invent numbers. Preformat each value "
            "with its unit. Use render_chart when the shape of the data "
            "matters, and render_stats for the top-line numbers. One to eight "
            "tiles."
        ),
        args_schema=RenderStatsInput,
    )
    read_tool = StructuredTool.from_function(
        coroutine=read_stats,
        name=READ_STATS_TOOL_NAME,
        description=(
            "Read the metric tile groups already saved for this project as "
            "JSON, newest first. Use it when the user refers to earlier "
            "numbers, when the answer needs exact values that are not in the "
            "prompt, or before drawing tiles that may already exist. "
            "Optionally filter by part of the title."
        ),
        args_schema=ReadStatsInput,
    )
    return render_tool, read_tool


def build_stats_tool(
    emit: Callable[[dict[str, Any]], None] | None = None,
) -> BaseTool:
    """The metric tile writer on its own, for callers that need only it."""
    tool, _ = build_stats_tools(emit)
    return tool
