"""Chart tool for the Rig agent.

The model sends a small, explicit chart spec instead of markup. The service
forwards it as a `chart` event, so the desktop can draw it with its own
components, keep it in the run log, and show the same chart on the Overview
page. Values are data: the tool validates their shape but never invents them.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Annotated, Any, Literal

from langchain_core.tools import BaseTool, StructuredTool
from pydantic import BaseModel, Field, StringConstraints

CHART_TOOL_NAME = "render_chart"

MAX_POINTS = 24

ChartLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
ChartTitle = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
ChartUnit = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]


class ChartPoint(BaseModel):
    """One labelled value in a chart."""

    label: ChartLabel = Field(description="Short category or time label.")
    value: float = Field(
        allow_inf_nan=False,
        description="Numeric value. Negative values are allowed.",
    )


class RenderChartInput(BaseModel):
    """Arguments of the chart tool."""

    title: ChartTitle = Field(description="Chart title.")
    unit: ChartUnit = Field(
        description="Unit shown under the title, for example 'USD' or 'requests/s'."
    )
    kind: Literal["bar", "line", "area", "pie"] = Field(
        default="bar",
        description=(
            "Bar for categories, line for an ordered series, area for a "
            "filled trend and pie for a small share breakdown."
        ),
    )
    points: list[ChartPoint] = Field(
        min_length=1,
        max_length=MAX_POINTS,
        description="One to twenty-four label/value points.",
    )
    description: str | None = Field(
        default=None,
        max_length=500,
        description="Optional accessible description; the client generates one.",
    )


def chart_spec(payload: RenderChartInput) -> dict[str, Any]:
    """The wire shape shared with the desktop and the API."""
    spec: dict[str, Any] = {
        "title": payload.title,
        "unit": payload.unit,
        "kind": payload.kind,
        "points": [
            {"label": point.label, "value": point.value}
            for point in payload.points
        ],
    }
    description = (payload.description or "").strip()
    if description:
        spec["description"] = description
    return spec


def chart_summary(spec: dict[str, Any]) -> str:
    """One line the model can read back after the call."""
    kind = spec.get("kind", "bar")
    points = spec.get("points", [])
    count = len(points)
    noun = "point" if count == 1 else "points"
    return (
        f'Rendered a {kind} chart "{spec.get("title")}" in '
        f'{spec.get("unit")} with {count} {noun}. The chart appears in '
        "the reply and on the project Overview. Use render_stats for a row of "
        "headline metric tiles instead."
    )


def build_chart_tool(
    emit: Callable[[dict[str, Any]], None] | None = None,
) -> BaseTool:
    """Bind the chart tool to one run's event stream.

    The tool has no filesystem or network access, so it is available even when
    a project has no folder, SSH target or other capability.
    """

    async def render_chart(
        title: str,
        unit: str,
        points: list[ChartPoint],
        kind: Literal["bar", "line", "area", "pie"] = "bar",
        description: str | None = None,
    ) -> str:
        payload = RenderChartInput(
            title=title,
            unit=unit,
            kind=kind,
            points=points,
            description=description,
        )
        for point in payload.points:
            if not math.isfinite(point.value):
                raise ValueError(f'Point "{point.label}" has a non-finite value.')
        if payload.kind == "pie" and any(point.value <= 0 for point in payload.points):
            raise ValueError("A pie chart needs positive values for every slice.")
        spec = chart_spec(payload)
        if emit is not None:
            emit({"type": "chart", "chart": spec})
        return chart_summary(spec)

    return StructuredTool.from_function(
        coroutine=render_chart,
        name=CHART_TOOL_NAME,
        description=(
            "Draw a chart in the reply and save it to the project Overview. "
            "Use it when the answer compares numbers: spend by service, CPU "
            "over time, replicas per pool. Use only values that came from tool "
            "output, the user's message or the project context; never invent "
            "numbers. Bar suits categories, line an ordered series, area a "
            "filled trend and pie a small share breakdown. At most 24 points."
        ),
        args_schema=RenderChartInput,
    )
