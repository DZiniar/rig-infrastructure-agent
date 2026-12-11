"""Tests for the approval policy, broker and decision endpoint."""

import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from rig_agent.app import RunState, app, runs
from rig_agent.approvals import (
    ApprovalBroker,
    approval_policy,
    sanitize_args,
    sanitize_preview,
)

client = TestClient(app)


class PolicyTests(unittest.TestCase):
    def test_defaults_ask_for_writes_and_commands(self) -> None:
        self.assertEqual(
            approval_policy(None),
            {"read": "auto", "write": "ask", "destructive": "ask"},
        )
        self.assertEqual(
            approval_policy({"approvals": "nope"}),
            {"read": "auto", "write": "ask", "destructive": "ask"},
        )

    def test_reads_valid_modes_and_never_auto_approves_destructive(self) -> None:
        self.assertEqual(
            approval_policy(
                {"approvals": {"read": "ask", "write": "auto", "destructive": "auto"}}
            ),
            {"read": "ask", "write": "auto", "destructive": "ask"},
        )

    def test_sanitizer_redacts_and_clips(self) -> None:
        clean = sanitize_args(
            {
                "token": "sk-abcdefgh12345678",
                "content": "Bearer abcdefghijkl",
                "nested": {"password": "hunter2"},
            }
        )
        self.assertEqual(clean["token"], "[redacted]")
        self.assertIn("[redacted]", clean["content"])
        self.assertEqual(clean["nested"]["password"], "[redacted]")
        self.assertIsNone(sanitize_preview(None))
        self.assertEqual(sanitize_preview({"kind": "text", "body": "x"})["body"], "x")


class BrokerTests(unittest.IsolatedAsyncioTestCase):
    def broker(self, events, timeout=1.0, policy=None):
        return ApprovalBroker(
            "run_1",
            events.append,
            policy or {"read": "auto", "write": "ask", "destructive": "ask"},
            timeout,
        )

    async def request(self, broker):
        return await broker.request(
            tool="write_file",
            risk="write",
            summary="write_file a.txt",
            args={"path": "a.txt"},
            preview={"kind": "text", "title": "Write a.txt", "body": "hi"},
        )

    async def test_allow_once_and_run_scope(self) -> None:
        events: list[dict] = []
        broker = self.broker(events)
        task = asyncio.create_task(self.request(broker))
        await asyncio.sleep(0)
        approval = events[0]["approval"]
        broker.resolve(approval["id"], "allow", "once")
        result = await task
        self.assertEqual(result["decision"], "allow")
        self.assertEqual(events[-1]["result"]["decision"], "allow")
        self.assertNotIn("write_file", broker.allowed_tools)

        task = asyncio.create_task(self.request(broker))
        await asyncio.sleep(0)
        approval_id = next(
            event["approval"]["id"]
            for event in reversed(events)
            if event.get("type") == "approval"
        )
        broker.resolve(approval_id, "allow", "run")
        await task
        self.assertIn("write_file", broker.allowed_tools)

        # A run-scope grant skips the next request without an approval event.
        count = len(events)
        result = await self.request(broker)
        self.assertEqual(result["decision"], "allow")
        self.assertEqual(len(events), count)

    async def test_deny_and_duplicate_resolution(self) -> None:
        events: list[dict] = []
        broker = self.broker(events)
        task = asyncio.create_task(self.request(broker))
        await asyncio.sleep(0)
        approval_id = events[0]["approval"]["id"]
        broker.resolve(approval_id, "deny", "run")
        self.assertEqual((await task)["decision"], "deny")
        with self.assertRaises(ValueError):
            broker.resolve(approval_id, "allow", "once")
        with self.assertRaises(KeyError):
            broker.resolve("missing", "allow", "once")

    async def test_timeout_resolves_as_deny(self) -> None:
        events: list[dict] = []
        broker = self.broker(events, timeout=0.02)
        result = await self.request(broker)
        self.assertEqual(result["decision"], "timeout")
        self.assertEqual(events[-1]["result"]["decision"], "timeout")

    async def test_forced_permission_request_ignores_auto_policy(self) -> None:
        events: list[dict] = []
        broker = ApprovalBroker(
            "run_1",
            events.append,
            {"read": "auto", "write": "auto", "destructive": "ask"},
            1.0,
        )
        task = asyncio.create_task(
            broker.request(
                tool="request_permission",
                risk="write",
                summary="Allow workspace writes",
                args={"capability": "write"},
                permission={"capability": "write"},
                force=True,
            )
        )
        await asyncio.sleep(0)
        self.assertEqual(events[0]["type"], "approval")
        self.assertEqual(
            events[0]["approval"]["permission"], {"capability": "write"}
        )
        broker.resolve(events[0]["approval"]["id"], "allow", "forever")
        result = await task
        self.assertEqual(result["scope"], "forever")
        self.assertNotIn("request_permission", broker.allowed_tools)

    async def test_deny_all_resolves_pending_futures(self) -> None:
        events: list[dict] = []
        broker = self.broker(events)
        task = asyncio.create_task(self.request(broker))
        await asyncio.sleep(0)
        broker.deny_all("run-cancelled")
        result = await task
        self.assertEqual(result["decision"], "deny")
        self.assertEqual(result["reason"], "run-cancelled")
        self.assertEqual(events[-1]["result"]["reason"], "run-cancelled")


class DecisionEndpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        runs.clear()
        self.settings = SimpleNamespace(
            api_key="key",
            service_token="secret",
            model="test",
            approval_timeout=1.0,
        )

    def tearDown(self) -> None:
        runs.clear()

    def test_endpoint_requires_auth_and_maps_statuses(self) -> None:
        headers = {"x-agent-token": "secret"}
        with patch("rig_agent.app.settings", self.settings):
            denied = client.post(
                "/runs/run_1/approvals/a1", json={"decision": "allow"}
            )
            unknown_run = client.post(
                "/runs/run_1/approvals/a1",
                json={"decision": "allow"},
                headers=headers,
            )

        self.assertEqual(denied.status_code, 401)
        self.assertEqual(unknown_run.status_code, 404)

    async def test_endpoint_resolves_once_then_conflicts(self) -> None:
        events: list[dict] = []
        broker = ApprovalBroker(
            "run_1",
            events.append,
            {"read": "auto", "write": "ask", "destructive": "ask"},
            1.0,
        )
        runs["run_1"] = RunState("run_1", asyncio.Queue(), broker)
        task = asyncio.create_task(
            broker.request(
                tool="write_file",
                risk="write",
                summary="write_file a.txt",
                args={"path": "a.txt"},
            )
        )
        await asyncio.sleep(0)
        approval_id = events[0]["approval"]["id"]
        headers = {"x-agent-token": "secret"}

        with patch("rig_agent.app.settings", self.settings):
            transport = ASGITransport(app=app)
            async with AsyncClient(
                transport=transport, base_url="http://test"
            ) as async_client:
                first = await async_client.post(
                    f"/runs/run_1/approvals/{approval_id}",
                    json={"decision": "allow", "scope": "once"},
                    headers=headers,
                )
                second = await async_client.post(
                    f"/runs/run_1/approvals/{approval_id}",
                    json={"decision": "allow", "scope": "once"},
                    headers=headers,
                )

        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json(), {"ok": True})
        self.assertEqual(second.status_code, 409)
        self.assertEqual((await task)["decision"], "allow")


if __name__ == "__main__":
    unittest.main()
