"""Tests for the metric tile tool and its event contract."""

import json
import unittest

from pydantic import ValidationError

from rig_agent.stats import (
    READ_STATS_TOOL_NAME,
    STATS_TOOL_NAME,
    RenderStatsInput,
    build_stats_tool,
    build_stats_tools,
    stats_spec,
    stats_summary,
)


class StatsSpecTests(unittest.TestCase):
    def test_keeps_tiles_and_drops_empty_fields(self) -> None:
        spec = stats_spec(
            RenderStatsInput(
                title="  Cluster ",
                items=[
                    {
                        "label": " Availability ",
                        "value": " 99.98% ",
                        "hint": " Last 30 days ",
                    },
                    {
                        "label": "Spend",
                        "value": "$18.4k",
                        "trend": "up",
                        "change": "6.2%",
                    },
                ],
            )
        )

        self.assertEqual(spec["title"], "Cluster")
        self.assertEqual(
            spec["items"],
            [
                {
                    "label": "Availability",
                    "value": "99.98%",
                    "hint": "Last 30 days",
                },
                {"label": "Spend", "value": "$18.4k", "trend": "up", "change": "6.2%"},
            ],
        )
        self.assertNotIn("description", spec)

    def test_rejects_empty_or_oversized_tile_groups(self) -> None:
        with self.assertRaises(ValidationError):
            RenderStatsInput(items=[])
        with self.assertRaises(ValidationError):
            RenderStatsInput(
                items=[{"label": str(index), "value": "1"} for index in range(9)]
            )

    def test_rejects_blank_values_and_bad_trends(self) -> None:
        with self.assertRaises(ValidationError):
            RenderStatsInput(items=[{"label": "Nodes", "value": "  "}])
        with self.assertRaises(ValidationError):
            RenderStatsInput(
                items=[{"label": "Nodes", "value": "12", "trend": "sideways"}]
            )

    def test_summary_counts_the_tiles(self) -> None:
        summary = stats_summary(
            {"items": [{"label": "Nodes", "value": "12 / 12"}]}
        )

        self.assertIn("Rendered 1 metric tile", summary)


class StatsToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_emits_one_stats_event_and_returns_a_summary(self) -> None:
        events: list[dict] = []
        tool = build_stats_tool(events.append)

        result = await tool.ainvoke(
            {
                "items": [
                    {"label": "Availability", "value": "99.98%"},
                    {"label": "Nodes", "value": "12 / 12"},
                ]
            }
        )

        self.assertEqual(tool.name, STATS_TOOL_NAME)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["type"], "stats")
        self.assertEqual(len(events[0]["stats"]["items"]), 2)
        self.assertIn("2 metric tiles", result)

    async def test_read_tool_returns_saved_and_new_tiles(self) -> None:
        existing = [
            {
                "title": "Old cluster",
                "items": [{"label": "Nodes", "value": "4"}],
            }
        ]
        render_tool, read_tool = build_stats_tools(None, existing)

        before = json.loads(await read_tool.ainvoke({}))
        self.assertEqual(before["count"], 1)
        self.assertEqual(before["stats"][0]["title"], "Old cluster")

        await render_tool.ainvoke(
            {"items": [{"label": "Spend", "value": "$18.4k"}]}
        )

        after = json.loads(await read_tool.ainvoke({"limit": 1}))
        self.assertEqual(after["count"], 1)
        self.assertEqual(after["saved"], 2)
        self.assertEqual(after["stats"][0]["items"][0]["label"], "Spend")
        self.assertEqual(read_tool.name, READ_STATS_TOOL_NAME)

        found = json.loads(await read_tool.ainvoke({"title": "old"}))
        self.assertEqual(found["count"], 1)
        self.assertEqual(found["stats"][0]["title"], "Old cluster")
