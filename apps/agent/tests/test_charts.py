"""Tests for the chart tool and its event contract."""

import json
import unittest

from pydantic import ValidationError

from rig_agent.charts import (
    CHART_TOOL_NAME,
    READ_CHARTS_TOOL_NAME,
    RenderChartInput,
    build_chart_tool,
    build_chart_tools,
    chart_spec,
    chart_summary,
)


class ChartSpecTests(unittest.TestCase):
    def test_keeps_points_and_trims_text(self) -> None:
        spec = chart_spec(
            RenderChartInput(
                title="  Spend by service ",
                unit=" USD ",
                kind="bar",
                points=[
                    {"label": " compute ", "value": 412.8},
                    {"label": "storage", "value": 88.1},
                ],
            )
        )

        self.assertEqual(spec["title"], "Spend by service")
        self.assertEqual(spec["unit"], "USD")
        self.assertEqual(
            spec["points"],
            [
                {"label": "compute", "value": 412.8},
                {"label": "storage", "value": 88.1},
            ],
        )
        self.assertNotIn("description", spec)

    def test_rejects_an_empty_or_oversized_chart(self) -> None:
        with self.assertRaises(ValidationError):
            RenderChartInput(title="x", unit="y", points=[])
        with self.assertRaises(ValidationError):
            RenderChartInput(
                title="x",
                unit="y",
                points=[{"label": str(index), "value": index} for index in range(25)],
            )

    def test_rejects_blank_labels_and_non_finite_values(self) -> None:
        with self.assertRaises(ValidationError):
            RenderChartInput(
                title="x", unit="y", points=[{"label": "  ", "value": 1}]
            )
        with self.assertRaises(ValidationError):
            RenderChartInput(
                title="x", unit="y", points=[{"label": "a", "value": float("inf")}]
            )

    def test_accepts_area_and_pie_kinds(self) -> None:
        for kind in ("area", "pie"):
            spec = chart_spec(
                RenderChartInput(
                    title="Spend",
                    unit="USD",
                    kind=kind,
                    points=[{"label": "compute", "value": 10}],
                )
            )
            self.assertEqual(spec["kind"], kind)

    def test_summary_names_the_chart(self) -> None:
        summary = chart_summary(
            {
                "title": "CPU",
                "unit": "%",
                "kind": "line",
                "points": [{"label": "a", "value": 1}],
            }
        )

        self.assertIn('line chart "CPU"', summary)
        self.assertIn("1 point.", summary)


class ChartToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_emits_one_chart_event_and_returns_a_summary(self) -> None:
        events: list[dict] = []
        tool = build_chart_tool(events.append)

        result = await tool.ainvoke(
            {
                "title": "Spend by service",
                "unit": "USD",
                "kind": "bar",
                "points": [
                    {"label": "compute", "value": 412.8},
                    {"label": "storage", "value": 88.1},
                ],
            }
        )

        self.assertEqual(tool.name, CHART_TOOL_NAME)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["type"], "chart")
        self.assertEqual(events[0]["chart"]["title"], "Spend by service")
        self.assertEqual(len(events[0]["chart"]["points"]), 2)
        self.assertIn("Spend by service", result)

    async def test_read_tool_returns_saved_and_new_charts(self) -> None:
        existing = [
            {
                "title": "Old spend",
                "unit": "USD",
                "kind": "bar",
                "points": [{"label": "compute", "value": 10}],
            }
        ]
        render_tool, read_tool = build_chart_tools(None, existing)

        before = json.loads(await read_tool.ainvoke({}))
        self.assertEqual(before["count"], 1)
        self.assertEqual(before["charts"][0]["title"], "Old spend")

        await render_tool.ainvoke(
            {
                "title": "New spend",
                "unit": "USD",
                "points": [{"label": "storage", "value": 4}],
            }
        )

        after = json.loads(await read_tool.ainvoke({"limit": 1}))
        self.assertEqual(after["count"], 1)
        self.assertEqual(after["saved"], 2)
        self.assertEqual(after["charts"][0]["title"], "New spend")
        self.assertEqual(read_tool.name, READ_CHARTS_TOOL_NAME)

        found = json.loads(await read_tool.ainvoke({"title": "old"}))
        self.assertEqual(found["count"], 1)
        self.assertEqual(found["charts"][0]["title"], "Old spend")

    async def test_pie_needs_positive_values(self) -> None:
        events: list[dict] = []
        tool = build_chart_tool(events.append)

        with self.assertRaises(ValueError):
            await tool.ainvoke(
                {
                    "title": "Mix",
                    "unit": "USD",
                    "kind": "pie",
                    "points": [{"label": "compute", "value": 0}],
                }
            )
        self.assertEqual(events, [])
