"""Unit tests for the pure helpers around the Rig agent service."""

import json
import unittest
from types import SimpleNamespace

from rig_agent.agents import (
    RIG_EXTERNAL_ONLY_PROMPT,
    RIG_EXTERNAL_READ_PROMPT,
    RIG_NO_TOOLS_PROMPT,
    RIG_TOOLS_PROMPT,
    project_context,
    system_prompt,
)
from rig_agent.app import (
    _is_loopback,
    chunk_text,
    chunk_usage,
    encode,
    tool_args,
    tool_detail,
)
from rig_agent.tools import read_permissions


class EncodeTests(unittest.TestCase):
    def test_writes_one_ndjson_line_and_keeps_unicode(self) -> None:
        line = encode({"type": "text", "delta": "Привет"})
        self.assertTrue(line.endswith(b"\n"))
        self.assertEqual(json.loads(line), {"type": "text", "delta": "Привет"})
        self.assertIn("Привет".encode(), line)


class ChunkTests(unittest.TestCase):
    def test_reads_string_content(self) -> None:
        self.assertEqual(chunk_text(SimpleNamespace(content="hello")), "hello")

    def test_reads_text_blocks_and_skips_reasoning(self) -> None:
        chunk = SimpleNamespace(
            content=[
                {"type": "reasoning", "text": "hidden"},
                {"type": "text", "text": "visible"},
                {"type": "text_delta", "text": " text"},
                "plain",
            ]
        )
        self.assertEqual(chunk_text(chunk), "visible text")

    def test_missing_content_is_empty(self) -> None:
        self.assertEqual(chunk_text(SimpleNamespace()), "")
        self.assertEqual(chunk_text({}), "")

    def test_usage_from_metadata(self) -> None:
        chunk = SimpleNamespace(
            usage_metadata={"input_tokens": 12, "output_tokens": 4}
        )
        self.assertEqual(chunk_usage(chunk), (12, 4))
        self.assertEqual(
            chunk_usage(
                {"usage_metadata": {"input_tokens": 3, "output_tokens": 1}}
            ),
            (3, 1),
        )

    def test_missing_usage_is_none(self) -> None:
        self.assertIsNone(chunk_usage(SimpleNamespace()))
        self.assertIsNone(chunk_usage({}))


class ToolEventTests(unittest.TestCase):
    def test_arguments_from_nested_dict(self) -> None:
        event = {"data": {"input": {"args": {"path": "README.md"}}}}
        self.assertEqual(tool_args(event), {"path": "README.md"})

    def test_arguments_from_plain_dict(self) -> None:
        event = {"data": {"input": {"path": "README.md"}}}
        self.assertEqual(tool_args(event), {"path": "README.md"})

    def test_arguments_from_list(self) -> None:
        event = {"data": {"input": [{"args": {"query": "needle"}}]}}
        self.assertEqual(tool_args(event), {"query": "needle"})

    def test_arguments_default_to_empty(self) -> None:
        self.assertEqual(tool_args({}), {})
        self.assertEqual(tool_args({"data": {"input": "text"}}), {})

    def test_detail_uses_the_first_meaningful_key(self) -> None:
        self.assertEqual(tool_detail({"path": "a", "command": "ls"}), "ls")
        self.assertEqual(tool_detail({"query": "  error  "}), "error")
        self.assertEqual(tool_detail({}), "read-only")

    def test_detail_is_shortened(self) -> None:
        self.assertEqual(len(tool_detail({"path": "x" * 400})), 160)


class LoopbackTests(unittest.TestCase):
    def test_loopback_addresses(self) -> None:
        for host in ("127.0.0.1", "::1", "localhost", "testclient"):
            self.assertTrue(_is_loopback(host), host)

    def test_other_addresses_are_not_loopback(self) -> None:
        for host in ("10.0.0.1", "example.com", ""):
            self.assertFalse(_is_loopback(host), host)


class PromptTests(unittest.TestCase):
    def test_no_tools_prompt(self) -> None:
        prompt = system_prompt(tools_available=False)
        self.assertIn(RIG_NO_TOOLS_PROMPT, prompt)

    def test_workspace_tools_prompt(self) -> None:
        prompt = system_prompt(tools_available=True, workspace_read=True)
        self.assertIn(RIG_TOOLS_PROMPT, prompt)
        self.assertNotIn(RIG_EXTERNAL_READ_PROMPT, prompt)

    def test_workspace_and_external_prompt(self) -> None:
        prompt = system_prompt(
            tools_available=True, workspace_read=True, external_read=True
        )
        self.assertIn(RIG_TOOLS_PROMPT, prompt)
        self.assertIn(RIG_EXTERNAL_READ_PROMPT, prompt)

    def test_external_only_prompt(self) -> None:
        prompt = system_prompt(
            tools_available=True, workspace_read=False, external_read=True
        )
        self.assertIn(RIG_EXTERNAL_ONLY_PROMPT, prompt)

    def test_context_without_name_is_empty(self) -> None:
        self.assertEqual(
            project_context(
                name=None,
                environment=None,
                provider=None,
                region=None,
                description=None,
            ),
            "",
        )

    def test_context_lists_project_fields(self) -> None:
        context = project_context(
            name="checkout-lab",
            environment="staging",
            provider="Hetzner",
            region="fsn1",
            description="Mock stack",
            directory="/srv/checkout",
            access_notes="make up",
        )
        self.assertIn("Project: checkout-lab", context)
        self.assertIn("Environment: staging", context)
        self.assertIn("Platform: Hetzner · fsn1", context)
        self.assertIn("Workspace folder: /srv/checkout", context)
        self.assertIn("make up", context)

    def test_context_skips_missing_optional_fields(self) -> None:
        context = project_context(
            name="minimal",
            environment=None,
            provider=None,
            region=None,
            description=None,
        )
        self.assertEqual(context, "Project: minimal")


class PermissionsTests(unittest.TestCase):
    def test_defaults_are_workspace_only(self) -> None:
        self.assertEqual(read_permissions(None), (True, False))
        self.assertEqual(read_permissions({}), (True, False))
        self.assertEqual(read_permissions({"read": "yes"}), (True, False))

    def test_reads_the_permission_flags(self) -> None:
        self.assertEqual(
            read_permissions({"read": {"workspace": False, "external": True}}),
            (False, True),
        )
        self.assertEqual(read_permissions({"read": {"external": "yes"}}), (True, False))


if __name__ == "__main__":
    unittest.main()
