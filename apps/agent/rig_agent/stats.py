"""Metric tile tool for the Rig agent.

Headline numbers read better as a row of small cards than as a chart: an
availability percentage, a ready-node count, a workload total and a spend
figure. The model supplies preformatted values; the tool validates the shape
and emits a `stats` event, so the desktop draws the tiles with its own
components and the Overview page can show the same saved group.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Annotated, Any, Literal

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field, StringConstraints

STATS_TOOL_NAME = "render_stats"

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


def build_stats_tool(
    emit: Callable[[dict[str, Any]], None] | None = None,
) -> BaseTool:
    """Bind the metric tile tool to one run's event stream."""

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
        if emit is not None:
            emit({"type": "stats", "stats": spec})
        return stats_summary(spec)

    return StructuredTool.from_function(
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
