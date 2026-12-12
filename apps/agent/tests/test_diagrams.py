"""Tests for the diagram tool and its event contract."""

import json
import unittest

from pydantic import ValidationError

from rig_agent.diagrams import (
    DIAGRAM_TOOL_NAME,
    READ_DIAGRAMS_TOOL_NAME,
    ReadDiagramsInput,
    RenderDiagramInput,
    build_diagram_tools,
    diagram_spec,
    diagram_summary,
)


class DiagramSpecTests(unittest.TestCase):
    def test_keeps_nodes_edges_and_trims_text(self) -> None:
        spec = diagram_spec(
            RenderDiagramInput(
                title="  Request flow ",
                kind="flow",
                nodes=[
                    {"id": "client", "label": " Client ", "kind": "actor"},
                    {
                        "id": "api",
                        "label": "API",
                        "detail": " checkout ",
                        "fields": None,
                    },
                ],
                edges=[
                    {
                        "from": "client",
                        "to": "api",
                        "label": " HTTPS ",
                        "style": "dashed",
                    }
                ],
            )
        )

        self.assertEqual(spec["title"], "Request flow")
        self.assertEqual(spec["kind"], "flow")
        self.assertTrue(spec["id"].startswith("d-"))
        self.assertEqual(spec["nodes"][0], {
            "id": "client",
            "label": "Client",
            "kind": "actor",
        })
        self.assertEqual(spec["nodes"][1]["detail"], "checkout")
        self.assertEqual(
            spec["edges"],
            [
                {
                    "from": "client",
                    "to": "api",
                    "label": "HTTPS",
                    "style": "dashed",
                }
            ],
        )
        self.assertNotIn("description", spec)

    def test_class_fields_and_methods_survive(self) -> None:
        spec = diagram_spec(
            RenderDiagramInput(
                title="Order",
                kind="class",
                nodes=[
                    {
                        "id": "order",
                        "label": "Order",
                        "fields": [" id: string "],
                        "methods": ["total(): Money"],
                    }
                ],
            )
        )

        self.assertEqual(spec["nodes"][0]["fields"], ["id: string"])
        self.assertEqual(spec["nodes"][0]["methods"], ["total(): Money"])
        self.assertEqual(spec["edges"], [])

    def test_keeps_node_description_and_facts(self) -> None:
        spec = diagram_spec(
            RenderDiagramInput(
                id="d-checkout",
                title="Checkout",
                kind="flow",
                nodes=[
                    {
                        "id": "api",
                        "label": "Checkout API",
                        "description": " Validates carts and creates orders. ",
                        "details": [
                            {"label": " Runtime ", "value": " Node 22 "},
                            {"label": "Port", "value": "8080"},
                        ],
                    }
                ],
            )
        )

        node = spec["nodes"][0]
        self.assertEqual(
            node["description"], "Validates carts and creates orders."
        )
        self.assertNotIn("service", node)
        self.assertEqual(
            node["details"],
            [
                {"label": "Runtime", "value": "Node 22"},
                {"label": "Port", "value": "8080"},
            ],
        )

    def test_keeps_node_service_name(self) -> None:
        spec = diagram_spec(
            RenderDiagramInput(
                title="Checkout",
                kind="flow",
                nodes=[
                    {
                        "id": "api",
                        "label": "Checkout API",
                        "service": " checkout-api ",
                    }
                ],
            )
        )

        self.assertEqual(spec["nodes"][0]["service"], "checkout-api")

    def test_rejects_blank_node_service(self) -> None:
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[{"id": "a", "label": "A", "service": "  "}],
            )

    def test_rejects_bad_node_facts(self) -> None:
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[
                    {
                        "id": "a",
                        "label": "A",
                        "details": [
                            {"label": f"Fact {index}", "value": "v"}
                            for index in range(9)
                        ],
                    }
                ],
            )
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[
                    {
                        "id": "a",
                        "label": "A",
                        "details": [{"label": "Port", "value": ""}],
                    }
                ],
            )
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[{"id": "a", "label": "A", "description": "x" * 601}],
            )

    def test_rejects_duplicate_ids_and_dangling_edges(self) -> None:
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[
                    {"id": "a", "label": "A"},
                    {"id": "a", "label": "B"},
                ],
            )
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[{"id": "a", "label": "A"}],
                edges=[{"from": "a", "to": "missing"}],
            )

    def test_rejects_an_empty_or_oversized_diagram(self) -> None:
        with self.assertRaises(ValidationError):
            RenderDiagramInput(title="x", nodes=[])
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[
                    {"id": f"n{index}", "label": str(index)}
                    for index in range(17)
                ],
            )
        with self.assertRaises(ValidationError):
            RenderDiagramInput(
                title="x",
                nodes=[{"id": "a", "label": "A"}],
                edges=[
                    {"from": "a", "to": "a"} for _ in range(33)
                ],
            )

    def test_summary_names_the_diagram(self) -> None:
        summary = diagram_summary(
            {
                "id": "d-checkout",
                "title": "Checkout",
                "kind": "sequence",
                "nodes": [{"id": "a", "label": "A"}],
                "edges": [{"from": "a", "to": "a"}],
            }
        )

        self.assertIn('sequence diagram "Checkout"', summary)
        self.assertIn("1 node", summary)
        self.assertIn("1 arrow", summary)

    def test_read_input_limits_the_page(self) -> None:
        self.assertEqual(ReadDiagramsInput().limit, 5)
        with self.assertRaises(ValidationError):
            ReadDiagramsInput(limit=0)
        with self.assertRaises(ValidationError):
            ReadDiagramsInput(limit=13)


class DiagramToolTests(unittest.IsolatedAsyncioTestCase):
    def test_tool_description_teaches_a_readable_diagram(self) -> None:
        render_tool, _ = build_diagram_tools()
        description = render_tool.description or ""
        self.assertIn("four to eight nodes", description)
        self.assertIn("avoid cycles", description)
        self.assertIn("POST /checkout", description)
        self.assertIn("description", description)
        self.assertIn("details", description)

    async def test_emits_one_diagram_event_and_returns_a_summary(self) -> None:
        events: list[dict] = []
        render_tool, _ = build_diagram_tools(events.append)

        result = await render_tool.ainvoke(
            {
                "title": "Request flow",
                "kind": "flow",
                "nodes": [
                    {"id": "client", "label": "Client", "kind": "actor"},
                    {"id": "api", "label": "API"},
                    {"id": "db", "label": "Postgres", "kind": "database"},
                ],
                "edges": [
                    {"from": "client", "to": "api", "label": "HTTPS"},
                    {"from": "api", "to": "db", "label": "SQL"},
                ],
            }
        )

        self.assertEqual(render_tool.name, DIAGRAM_TOOL_NAME)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["type"], "diagram")
        self.assertEqual(events[0]["diagram"]["title"], "Request flow")
        self.assertEqual(len(events[0]["diagram"]["nodes"]), 3)
        self.assertIn("Request flow", result)

    async def test_read_tool_returns_saved_and_new_diagrams(self) -> None:
        existing = [
            {
                "title": "Old flow",
                "kind": "flow",
                "nodes": [{"id": "a", "label": "A", "kind": "service"}],
                "edges": [],
            }
        ]
        render_tool, read_tool = build_diagram_tools(None, existing)

        before = json.loads(await read_tool.ainvoke({}))
        self.assertEqual(before["count"], 1)
        self.assertEqual(before["diagrams"][0]["title"], "Old flow")

        await render_tool.ainvoke(
            {
                "title": "New flow",
                "nodes": [{"id": "b", "label": "B"}],
            }
        )

        after = json.loads(await read_tool.ainvoke({"limit": 1}))
        self.assertEqual(after["count"], 1)
        self.assertEqual(after["saved"], 2)
        self.assertEqual(after["diagrams"][0]["title"], "New flow")
        self.assertEqual(read_tool.name, READ_DIAGRAMS_TOOL_NAME)

    async def test_editing_keeps_one_saved_version(self) -> None:
        events: list[dict] = []
        existing = [
            {
                "id": "d-flow",
                "title": "Old flow",
                "kind": "flow",
                "nodes": [{"id": "a", "label": "A", "kind": "service"}],
                "edges": [],
            }
        ]
        render_tool, read_tool = build_diagram_tools(events.append, existing)

        result = await render_tool.ainvoke(
            {
                "id": "d-flow",
                "title": "New flow",
                "nodes": [{"id": "b", "label": "B"}],
            }
        )

        self.assertIn("Updated", result)
        self.assertEqual(events[0]["diagram"]["id"], "d-flow")
        after = json.loads(await read_tool.ainvoke({}))
        self.assertEqual(after["count"], 1)
        self.assertEqual(after["saved"], 1)
        self.assertEqual(after["diagrams"][0]["title"], "New flow")

    async def test_read_tool_filters_by_title(self) -> None:
        _, read_tool = build_diagram_tools(
            None,
            [
                {"title": "Checkout flow", "kind": "flow", "nodes": [], "edges": []},
                {"title": "Order class", "kind": "class", "nodes": [], "edges": []},
            ],
        )

        found = json.loads(await read_tool.ainvoke({"title": "class"}))
        self.assertEqual(found["count"], 1)
        self.assertEqual(found["diagrams"][0]["title"], "Order class")

        empty = json.loads(await read_tool.ainvoke({"title": "missing"}))
        self.assertEqual(empty["count"], 0)
        self.assertEqual(empty["saved"], 2)
