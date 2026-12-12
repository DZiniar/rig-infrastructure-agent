"""HTTP surface tests for the Rig agent service."""

import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from rig_agent.app import app

client = TestClient(app)
run_body = {"runId": "run_1", "message": "hello"}


class HealthTests(unittest.TestCase):
    def test_health_reports_the_service_and_model(self) -> None:
        response = client.get("/health")

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["ok"], True)
        self.assertEqual(body["service"], "rig-agent")
        self.assertIsInstance(body["model"], str)
        self.assertIsInstance(body["models"], list)
        self.assertIn(body["model"], body["models"])
        self.assertIsInstance(body["contextWindow"], int)
        self.assertGreater(body["contextWindow"], 0)
        self.assertIsInstance(body["configured"], bool)


class RunTests(unittest.TestCase):
    def test_run_requires_a_valid_body(self) -> None:
        response = client.post("/run", json={})

        self.assertEqual(response.status_code, 422)

    def test_run_is_unavailable_without_a_model_key(self) -> None:
        settings = SimpleNamespace(api_key=None, service_token=None, model="test")
        with patch("rig_agent.app.settings", settings):
            response = client.post("/run", json=run_body)

        self.assertEqual(response.status_code, 503)
        self.assertIn("OPENCODE_API_KEY", response.json()["detail"])

    def test_token_protects_the_run_endpoint(self) -> None:
        settings = SimpleNamespace(api_key=None, service_token="secret", model="test")
        with patch("rig_agent.app.settings", settings):
            denied = client.post("/run", json=run_body)
            allowed = client.post(
                "/run", json=run_body, headers={"x-agent-token": "secret"}
            )

        self.assertEqual(denied.status_code, 401)
        # Auth passed; the missing model key is the next check.
        self.assertEqual(allowed.status_code, 503)


class CompactTests(unittest.TestCase):
    def test_compact_streams_a_briefing_without_tools(self) -> None:
        settings = SimpleNamespace(
            api_key="key",
            service_token=None,
            model="test",
            recursion_limit=25,
        )
        captured: dict = {}

        class FakeGraph:
            async def astream_events(self, state, **_kwargs):
                yield {"event": "on_chain_start", "name": "LangGraph"}
                yield {
                    "event": "on_chat_model_stream",
                    "data": {"chunk": SimpleNamespace(content="## Conversation so far")},
                }

        def fake_graph(model, tools, prompt):
            captured["tools"] = tools
            captured["prompt"] = prompt
            return FakeGraph()

        with (
            patch("rig_agent.app.settings", settings),
            patch("rig_agent.app.build_model", return_value=object()),
            patch("rig_agent.app.build_graph", side_effect=fake_graph),
        ):
            response = client.post(
                "/run",
                json={
                    "runId": "run_compact",
                    "message": "Summarize the conversation so far.",
                    "compact": True,
                    "history": [{"role": "user", "content": "check the gateway"}],
                },
            )

        self.assertEqual(response.status_code, 200)
        events = [json.loads(line) for line in response.text.splitlines()]
        self.assertEqual(captured["tools"], [])
        self.assertIn("briefing", captured["prompt"])
        self.assertIn({"type": "status", "status": "planning"}, events)
        self.assertIn(
            {"type": "text", "delta": "## Conversation so far"}, events
        )
        self.assertEqual(events[-1]["type"], "done")
