"""HTTP surface tests for the Rig agent service."""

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
