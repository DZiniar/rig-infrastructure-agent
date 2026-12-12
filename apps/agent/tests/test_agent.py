"""Unit tests for the pure helpers around the Rig agent service."""

import asyncio
import json
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from langchain_core.tools import ToolException
from langgraph.errors import GraphRecursionError

from rig_agent.agents import (
    RIG_CHART_PROMPT,
    RIG_DIAGRAM_PROMPT,
    RIG_EXTERNAL_ONLY_PROMPT,
    RIG_EXTERNAL_READ_PROMPT,
    RIG_NO_TOOLS_PROMPT,
    RIG_PERMISSION_PROMPT,
    RIG_SAVED_VISUALS_PROMPT,
    RIG_SSH_PROMPT,
    RIG_SSH_SETUP_PROMPT,
    RIG_TOOLS_PROMPT,
    project_context,
    saved_visuals_context,
    system_prompt,
)
from rig_agent.app import (
    PermissionsContext,
    _is_loopback,
    chunk_text,
    chunk_usage,
    encode,
    pump_graph,
    tool_args,
    tool_detail,
)
from rig_agent.tools import (
    build_workspace_tools,
    check_ssh_target,
    command_risk,
    docker_read_only,
    docker_ssh_env,
    exec_commands,
    grant_permission,
    infra_access,
    read_permissions,
    ssh_target,
    validate_argv,
    write_permissions,
)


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
        self.assertEqual(tool_detail({"argv": ["free", "-h"]}), "free -h")
        self.assertEqual(tool_detail({}), "read-only")

    def test_detail_is_shortened(self) -> None:
        self.assertEqual(len(tool_detail({"path": "x" * 400})), 160)


class PumpGraphTests(unittest.IsolatedAsyncioTestCase):
    async def collect(self, events: list[dict]) -> list[dict]:
        class FakeGraph:
            async def astream_events(self, *_args, **_kwargs):
                for event in events:
                    yield event

        queue: asyncio.Queue[bytes | None] = asyncio.Queue()
        await pump_graph(FakeGraph(), [], queue)
        collected: list[dict] = []
        while True:
            item = await queue.get()
            if item is None:
                break
            collected.append(json.loads(item))
        return collected

    async def test_docker_read_commands_show_a_read_risk(self) -> None:
        events = [
            {
                "event": "on_tool_start",
                "name": "run_command",
                "run_id": "d1",
                "data": {"input": {"args": {"argv": ["docker", "ps"]}}},
            },
            {
                "event": "on_tool_start",
                "name": "run_command",
                "run_id": "d2",
                "data": {"input": {"args": {"argv": ["docker", "rm", "web"]}}},
            },
        ]

        class FakeGraph:
            async def astream_events(self, *_args, **_kwargs):
                for event in events:
                    yield event

        queue: asyncio.Queue[bytes | None] = asyncio.Queue()
        await pump_graph(
            FakeGraph(),
            [],
            queue,
            {"run_command": "destructive"},
            docker_read=True,
        )
        collected: list[dict] = []
        while True:
            item = await queue.get()
            if item is None:
                break
            collected.append(json.loads(item))
        risks = {
            event["tool"]["id"]: event["tool"].get("risk")
            for event in collected
            if event["type"] == "tool"
        }
        self.assertEqual(risks["d1"], "read")
        self.assertEqual(risks["d2"], "destructive")

    async def test_replays_a_tool_result_before_marking_it_done(self) -> None:
        events = await self.collect(
            [
                {
                    "event": "on_tool_start",
                    "name": "docker_containers",
                    "run_id": "t1",
                    "data": {"input": {}},
                },
                {
                    "event": "on_tool_end",
                    "name": "docker_containers",
                    "run_id": "t1",
                    "data": {"output": SimpleNamespace(content="8 containers")},
                },
            ]
        )
        names = [event["type"] for event in events]
        self.assertIn("tool_output", names)
        done_tool = max(i for i, name in enumerate(names) if name == "tool")
        self.assertLess(names.index("tool_output"), done_tool)
        output = next(event for event in events if event["type"] == "tool_output")
        self.assertEqual(output["name"], "docker_containers")
        self.assertEqual(output["stream"], "stdout")
        self.assertEqual(output["delta"], "8 containers")

    async def test_does_not_replay_a_streaming_command(self) -> None:
        events = await self.collect(
            [
                {
                    "event": "on_tool_start",
                    "name": "run_command",
                    "run_id": "t2",
                    "data": {"input": {"argv": ["uptime"]}},
                },
                {
                    "event": "on_tool_end",
                    "name": "run_command",
                    "run_id": "t2",
                    "data": {"output": SimpleNamespace(content="$ fake\ndone")},
                },
            ]
        )
        self.assertNotIn(
            "tool_output", [event["type"] for event in events]
        )
        done = next(
            event["tool"]
            for event in events
            if event["type"] == "tool" and event["tool"]["state"] == "done"
        )
        self.assertEqual(done["output"], "$ fake\ndone")
        self.assertEqual(done["detail"], "uptime")

    async def test_tool_errors_keep_the_message(self) -> None:
        events = await self.collect(
            [
                {
                    "event": "on_tool_start",
                    "name": "observability_logs",
                    "run_id": "t3",
                    "data": {"input": {"query": "web"}},
                },
                {
                    "event": "on_tool_error",
                    "name": "observability_logs",
                    "run_id": "t3",
                    "data": {
                        "error": ToolException(
                            "Loki is not configured for this project."
                        )
                    },
                },
            ]
        )
        failed = next(
            event["tool"]
            for event in events
            if event["type"] == "tool" and event["tool"]["state"] == "error"
        )
        self.assertIn("Loki is not configured", failed["output"])


class RecursionTests(unittest.IsolatedAsyncioTestCase):
    async def test_reports_the_step_limit_instead_of_a_generic_failure(self) -> None:
        class FakeGraph:
            async def astream_events(self, *_args, **_kwargs):
                if False:  # pragma: no cover - keeps this an async generator
                    yield {}
                raise GraphRecursionError("Recursion limit reached")

        queue: asyncio.Queue[bytes | None] = asyncio.Queue()
        await pump_graph(FakeGraph(), [], queue)
        collected: list[dict] = []
        while True:
            item = await queue.get()
            if item is None:
                break
            collected.append(json.loads(item))
        self.assertEqual(collected[-1]["type"], "error")
        self.assertIn("steps", collected[-1]["message"])
        self.assertIn("AGENT_RECURSION_LIMIT", collected[-1]["message"])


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

    def test_prompt_prefers_native_tools_over_commands(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            exec_commands=["docker", "git"],
        )
        self.assertIn("Prefer a purpose-built tool over a command", prompt)
        self.assertIn("Reach for run_command or ssh_run_command only", prompt)
        self.assertIn("cat, ls, grep", prompt)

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

    def test_infra_and_docker_prompts(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            workspace_read=False,
            infra_enabled=True,
            docker_enabled=True,
        )
        self.assertIn("infra_overview", prompt)
        self.assertIn("docker_containers", prompt)
        self.assertIn("configured SSH target", prompt)
        self.assertIn("instead of docker ps", prompt)

    def test_ssh_prompt_routes_docker_to_the_native_tools(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            workspace_read=False,
            docker_enabled=True,
            ssh_target={
                "user": "rig",
                "host": "deploy.example.com",
                "port": 22,
                "workspace": "/srv/app",
                "exec": True,
            },
            exec_commands=["docker"],
        )
        self.assertIn("docker_* follows this SSH target", prompt)
        self.assertIn("use them for Docker on this host", prompt)

    def test_chart_prompt_with_and_without_workspace_tools(self) -> None:
        prompt = system_prompt(tools_available=True, charts=True)
        self.assertIn(RIG_CHART_PROMPT, prompt)
        self.assertIn(RIG_DIAGRAM_PROMPT, prompt)
        self.assertIn("four to eight nodes", prompt)
        self.assertIn("Avoid cycles", prompt)

        no_folder = system_prompt(tools_available=False, charts=True)
        self.assertIn(RIG_CHART_PROMPT, no_folder)
        self.assertIn(RIG_DIAGRAM_PROMPT, no_folder)
        self.assertIn(RIG_NO_TOOLS_PROMPT, no_folder)

    def test_permission_prompt_forces_the_call(self) -> None:
        prompt = system_prompt(tools_available=True, permission_requests=True)
        self.assertIn(RIG_PERMISSION_PROMPT, prompt)
        self.assertIn("call request_permission as your next action in the same turn", prompt)
        self.assertIn("Do not announce a request in prose", prompt)

    def test_saved_visuals_summary_is_readable_without_tools(self) -> None:
        context = saved_visuals_context(
            [
                {
                    "id": "d-flow",
                    "title": "Checkout architecture",
                    "kind": "flow",
                    "nodes": [
                        {"id": "web", "label": "Web app", "kind": "actor"},
                        {
                            "id": "api",
                            "label": "Checkout API",
                            "kind": "service",
                            "detail": "payments",
                        },
                        {"id": "db", "label": "Orders", "kind": "database"},
                    ],
                    "edges": [
                        {"from": "web", "to": "api", "label": "HTTPS"},
                        {"from": "api", "to": "db", "label": "SQL"},
                    ],
                }
            ],
            [
                {
                    "title": "Spend by service",
                    "unit": "USD",
                    "kind": "bar",
                    "points": [{"label": "compute", "value": 412.8}],
                }
            ],
            [
                {
                    "title": "Cluster",
                    "items": [
                        {
                            "label": "Availability",
                            "value": "99.98%",
                            "hint": "30 days",
                            "trend": "up",
                            "change": "6.2%",
                        }
                    ],
                }
            ],
        )

        self.assertIn("Checkout architecture", context)
        self.assertIn("id d-flow", context)
        self.assertIn("Web app [actor]", context)
        self.assertIn("web -> api (HTTPS)", context)
        self.assertIn("compute=412.8", context)
        self.assertIn("Availability=99.98%", context)
        self.assertIn("6.2%", context)

    def test_saved_visuals_summary_handles_an_empty_project(self) -> None:
        self.assertEqual(
            saved_visuals_context([], [], []),
            "Saved project visuals: none yet.",
        )

    def test_prompt_includes_saved_visuals(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            charts=True,
            saved_visuals="Saved project visuals: none yet.",
        )
        self.assertIn(RIG_SAVED_VISUALS_PROMPT, prompt)
        self.assertIn("Saved project visuals: none yet.", prompt)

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

    def test_write_is_off_unless_explicitly_enabled(self) -> None:
        self.assertFalse(write_permissions(None))
        self.assertFalse(write_permissions({"write": {"workspace": False}}))
        self.assertFalse(write_permissions({"write": {"workspace": "yes"}}))
        self.assertTrue(write_permissions({"write": {"workspace": True}}))

    def test_request_model_keeps_infra_switches(self) -> None:
        context = PermissionsContext.model_validate(
            {"infra": {"enabled": True, "docker": True}}
        )
        self.assertTrue(context.infra.enabled)
        self.assertTrue(context.infra.docker)
        self.assertEqual(
            context.model_dump()["infra"], {"enabled": True, "docker": True}
        )


class ExecPermissionTests(unittest.TestCase):
    def test_exec_is_off_by_default(self) -> None:
        self.assertEqual(exec_commands(None), [])
        self.assertEqual(exec_commands({}), [])
        self.assertEqual(
            exec_commands({"exec": {"enabled": False, "commands": ["git"]}}), []
        )
        self.assertEqual(
            exec_commands({"exec": {"enabled": True, "commands": "git"}}), []
        )

    def test_exec_revalidates_the_allowlist(self) -> None:
        self.assertEqual(
            exec_commands(
                {
                    "exec": {
                        "enabled": True,
                        "commands": [
                            "git",
                            "git",
                            "docker",
                            "sudo",
                            "/usr/bin/git",
                            "bash",
                            42,
                        ],
                    }
                }
            ),
            ["git", "docker", "sudo"],
        )

    def test_granting_exec_keeps_saved_commands_disabled_or_not(self) -> None:
        permissions = {
            "exec": {"enabled": False, "commands": ["git", "docker"]}
        }
        self.assertIsNone(grant_permission(permissions, "exec", ["kubectl"]))
        self.assertEqual(
            exec_commands(permissions), ["git", "docker", "kubectl"]
        )

        enabled = {"exec": {"enabled": True, "commands": ["git"]}}
        self.assertIsNone(grant_permission(enabled, "exec", ["git", "kubectl"]))
        self.assertEqual(exec_commands(enabled), ["git", "kubectl"])

    def test_validate_argv(self) -> None:
        commands = ["git", "docker"]
        self.assertIsNone(validate_argv(["git", "status"], commands))
        self.assertIn("allowlist", validate_argv(["rm", "-rf", "/"], commands))
        self.assertIn("NUL", validate_argv(["git", "a\nb"], commands))
        self.assertIn("argument", validate_argv(["git", "x" * 600], commands))

    def test_exec_prompt_lists_commands(self) -> None:
        prompt = system_prompt(
            tools_available=True, workspace_read=False, exec_commands=["git"]
        )
        self.assertIn("git", prompt)
        self.assertIn("run_command", prompt)
        self.assertIn("approval", prompt)

    def test_write_prompt(self) -> None:
        prompt = system_prompt(
            tools_available=True, workspace_read=True, write_workspace=True
        )
        self.assertIn("write_file", prompt)

    def test_ssh_prompt(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            workspace_read=False,
            ssh_target={
                "user": "rig",
                "host": "deploy.example.com",
                "port": 22,
                "workspace": "/srv/app",
                "write": True,
                "exec": True,
            },
            exec_commands=["git"],
        )
        self.assertIn(RIG_SSH_PROMPT.format(
            user="rig", host="deploy.example.com", port=22, workspace="/srv/app"
        ), prompt)
        self.assertIn("ssh_write_file", prompt)
        self.assertIn("ssh_run_command", prompt)

    def test_ssh_setup_prompt_when_no_target_is_saved(self) -> None:
        prompt = system_prompt(
            tools_available=True, workspace_read=False, ssh_available=True
        )
        self.assertIn(RIG_SSH_SETUP_PROMPT, prompt)
        self.assertIn("request_permission", prompt)
        without_ssh = system_prompt(tools_available=True, workspace_read=False)
        self.assertNotIn(RIG_SSH_SETUP_PROMPT, without_ssh)


class SshTargetTests(unittest.TestCase):
    def target(self, **overrides):
        value = {
            "enabled": True,
            "host": "deploy.example.com",
            "port": 2222,
            "user": "rig",
            "workspace": "/srv/app",
            "identityFile": "~/.ssh/rig",
            "knownHosts": "/home/rig/.ssh/known_hosts",
            "write": True,
            "exec": True,
        }
        value.update(overrides)
        return {"ssh": value}

    def test_accepts_a_complete_target(self) -> None:
        self.assertEqual(
            ssh_target(self.target()),
            {
                "host": "deploy.example.com",
                "port": 2222,
                "user": "rig",
                "workspace": "/srv/app",
                "identity": "~/.ssh/rig",
                "known_hosts": "/home/rig/.ssh/known_hosts",
                "write": True,
                "exec": True,
            },
        )

    def test_drops_a_disabled_or_partial_target(self) -> None:
        self.assertIsNone(ssh_target(None))
        self.assertIsNone(ssh_target({}))
        self.assertIsNone(ssh_target(self.target(enabled=False)))
        self.assertIsNone(ssh_target(self.target(host="user@host")))
        self.assertIsNone(ssh_target(self.target(user="rig;rm")))
        self.assertIsNone(ssh_target(self.target(workspace="relative")))

    def test_normalizes_unsafe_optional_values(self) -> None:
        target = ssh_target(
            self.target(port=70000, identityFile="id_rsa", knownHosts="a\nb")
        )
        self.assertEqual(target["port"], 22)
        self.assertEqual(target["identity"], "")
        self.assertEqual(target["known_hosts"], "")


class SshToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_lists_a_remote_workspace_with_the_fake_binary(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            script = (
                "#!/usr/bin/env python3\n"
                "import json\n"
                "print(json.dumps({'path':'.','entries':[{'name':'README.md','path':'README.md','type':'file','size':5}]}))\n"
            )
            env: dict[str, str] = {}
            for name in (
                "rig-ssh-list-directory",
                "rig-ssh-read-file",
                "rig-ssh-search-workspace",
                "rig-ssh-write-file",
                "rig-ssh-run-command",
            ):
                binary = os.path.join(bin_dir, name)
                with open(binary, "w", encoding="utf-8") as handle:
                    handle.write(script)
                os.chmod(binary, 0o755)
                key = "RIG_" + name.removeprefix("rig-").replace("-", "_").upper() + "_BINARY"
                env[key] = binary
            permissions = {
                "ssh": {
                    "enabled": True,
                    "host": "deploy.example.com",
                    "port": 22,
                    "user": "rig",
                    "workspace": "/srv/app",
                }
            }
            with patch.dict(os.environ, env):
                specs = build_workspace_tools(root, permissions)
            names = {spec.tool.name for spec in specs}
            self.assertIn("ssh_list_directory", names)
            self.assertIn("ssh_write_file", names)
            self.assertIn("ssh_run_command", names)
            write_spec = next(
                spec for spec in specs if spec.tool.name == "ssh_write_file"
            )
            with self.assertRaises(ToolException) as caught:
                await write_spec.tool.ainvoke({"path": "a.txt", "content": "hi"})
            self.assertIn("request_permission", str(caught.exception))
            tool = next(
                spec.tool for spec in specs if spec.tool.name == "ssh_list_directory"
            )
            result = await tool.ainvoke({"path": "."})
            self.assertIn("README.md", result)

    def fake_ssh_binaries(self, bin_dir: str) -> dict[str, str]:
        env: dict[str, str] = {}
        script = "#!/usr/bin/env python3\nimport json\nprint(json.dumps({'path':'.','entries':[]}))\n"
        for name in (
            "rig-ssh-list-directory",
            "rig-ssh-read-file",
            "rig-ssh-search-workspace",
            "rig-ssh-write-file",
            "rig-ssh-run-command",
        ):
            binary = os.path.join(bin_dir, name)
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write(script)
            os.chmod(binary, 0o755)
            key = (
                "RIG_"
                + name.removeprefix("rig-").replace("-", "_").upper()
                + "_BINARY"
            )
            env[key] = binary
        return env

    async def test_ssh_tools_are_bound_without_a_saved_target(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            with patch.dict(os.environ, self.fake_ssh_binaries(bin_dir)):
                specs = build_workspace_tools(root, {})
            names = {spec.tool.name for spec in specs}
            self.assertIn("ssh_list_directory", names)
            tool = next(
                spec.tool for spec in specs if spec.tool.name == "ssh_list_directory"
            )
            with self.assertRaises(ToolException) as caught:
                await tool.ainvoke({"path": "."})
            self.assertIn("request_permission", str(caught.exception))

    async def test_request_permission_accepts_an_ssh_target(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            requests: list[dict] = []

            async def approve(**request):
                requests.append(request)
                return {"decision": "allow", "scope": "forever"}

            permissions: dict = {}
            with patch.dict(os.environ, self.fake_ssh_binaries(bin_dir)):
                specs = build_workspace_tools(
                    root, permissions, approve=approve
                )
            request = next(
                spec for spec in specs if spec.tool.name == "request_permission"
            )
            result = await request.tool.ainvoke(
                {
                    "capability": "ssh",
                    "reason": "The user asked me to read the deploy logs",
                    "ssh_host": "deploy.example.com",
                    "ssh_user": "rig",
                    "ssh_workspace": "/srv/app",
                    "ssh_identity_file": "~/.ssh/rig",
                }
            )
            self.assertIn("granted", result)
            self.assertEqual(requests[0]["permission"]["capability"], "ssh")
            self.assertEqual(
                requests[0]["permission"]["ssh"]["host"], "deploy.example.com"
            )
            target = ssh_target(permissions)
            self.assertIsNotNone(target)
            self.assertEqual(target["user"], "rig")
            self.assertEqual(target["workspace"], "/srv/app")

    async def test_checks_a_target_with_the_fake_binary(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir:
            binary = os.path.join(bin_dir, "rig-ssh-check")
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write(
                    "#!/usr/bin/env python3\n"
                    "import json, sys\n"
                    "print(json.dumps({'root':'/srv/app','argv':sys.argv[1:]}))\n"
                )
            os.chmod(binary, 0o755)
            target = {
                "host": "deploy.example.com",
                "port": 22,
                "user": "rig",
                "workspace": "/srv/app",
                "identity": "",
                "known_hosts": "",
            }
            with patch.dict(os.environ, {"RIG_SSH_CHECK_BINARY": binary}):
                data, error = await check_ssh_target(target)

            self.assertIsNone(error)
            self.assertEqual(data["root"], "/srv/app")
            self.assertIn("--workspace", data["argv"])


class InfraToolTests(unittest.IsolatedAsyncioTestCase):
    def fake_binaries(
        self, directory: str, names: tuple[str, ...], payload: str
    ) -> dict[str, str]:
        env: dict[str, str] = {}
        for name in names:
            binary = os.path.join(directory, name)
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write(
                    "#!/usr/bin/env python3\n"
                    "import json, sys\n"
                    f"print(json.dumps({payload}))\n"
                )
            os.chmod(binary, 0o755)
            key = "RIG_" + name.removeprefix("rig-").replace("-", "_").upper() + "_BINARY"
            env[key] = binary
        return env

    async def test_host_inventory_tools_are_read_only_and_gated(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            infra = self.fake_binaries(
                bin_dir,
                (
                    "rig-infra-overview",
                    "rig-infra-resources",
                    "rig-infra-network",
                    "rig-infra-ports",
                    "rig-infra-processes",
                    "rig-infra-services",
                ),
                "{'hostname':'rig','os':'Linux','kernel':'6.12','arch':'x86_64',"
                "'uptimeSeconds':3600,'cpus':4,'load':{'one':0.5,'five':0.4,"
                "'fifteen':0.3},'memory':{'totalBytes':100,'usedBytes':50,"
                "'availableBytes':50,'usedPercent':50},'diskTotalBytes':1000,"
                "'diskFreeBytes':500}"
            )
            permissions = {"read": {"workspace": True}, "infra": {"enabled": True}}
            with patch.dict(os.environ, infra):
                specs = build_workspace_tools(root, permissions)

            names = {spec.tool.name for spec in specs}
            self.assertIn("infra_overview", names)
            self.assertIn("infra_ports", names)
            docker_spec = next(
                (spec for spec in specs if spec.tool.name == "docker_overview"),
                None,
            )
            if docker_spec is not None:
                with self.assertRaises(ToolException) as caught:
                    await docker_spec.tool.ainvoke({})
                self.assertIn("request_permission", str(caught.exception))
            self.assertTrue(
                all(spec.risk == "read" for spec in specs if spec.tool.name.startswith("infra_"))
            )

            tool = next(spec.tool for spec in specs if spec.tool.name == "infra_overview")
            result = await tool.ainvoke({})
            self.assertIn("rig", result)
            self.assertIn("4 CPUs", result)
            self.assertIn("50 B", result)

    async def test_docker_tools_need_the_docker_switch(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            docker = self.fake_binaries(
                bin_dir,
                (
                    "rig-docker-overview",
                    "rig-docker-containers",
                    "rig-docker-inspect",
                    "rig-docker-logs",
                    "rig-docker-stats",
                    "rig-docker-images",
                    "rig-docker-networks",
                    "rig-docker-volumes",
                ),
                "{'containers':[{'id':'0123456789ab','name':'web','image':'web:1',"
                "'state':'running','status':'Up 2 hours (healthy)',"
                "'health':'healthy','ports':[{'privatePort':80,"
                "'publicPort':8080,'type':'tcp'}]}],'total':1}",
            )
            permissions = {"read": {"workspace": True}, "infra": {"enabled": True}}
            with patch.dict(os.environ, docker):
                disabled = build_workspace_tools(root, permissions)
            tool = next(
                spec.tool
                for spec in disabled
                if spec.tool.name == "docker_containers"
            )
            with self.assertRaises(ToolException) as caught:
                await tool.ainvoke({"all": True, "limit": 10})
            self.assertIn("request_permission", str(caught.exception))

            permissions["infra"]["docker"] = True
            with patch.dict(os.environ, docker):
                specs = build_workspace_tools(root, permissions)
            self.assertIn("docker_containers", {spec.tool.name for spec in specs})
            tool = next(
                spec.tool for spec in specs if spec.tool.name == "docker_containers"
            )
            result = await tool.ainvoke({"all": True, "limit": 10})
            self.assertIn("web", result)
            self.assertIn("running", result)
            self.assertIn("healthy", result)

    async def test_docker_tools_follow_the_ssh_target(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            docker = self.fake_binaries(
                bin_dir,
                (
                    "rig-docker-overview",
                    "rig-docker-containers",
                    "rig-docker-inspect",
                    "rig-docker-logs",
                    "rig-docker-stats",
                    "rig-docker-images",
                    "rig-docker-networks",
                    "rig-docker-volumes",
                ),
                "{}",
            )
            binary = docker["RIG_DOCKER_OVERVIEW_BINARY"]
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write(
                    "#!/usr/bin/env python3\n"
                    "import json, os\n"
                    "print(json.dumps({"
                    "'serverVersion': os.environ.get('RIG_DOCKER_SSH_HOST', 'local'),"
                    "'apiVersion': '1.55', 'operatingSystem': '',"
                    "'containersRunning': 7, 'containersPaused': 0,"
                    "'containersStopped': 0, 'images': 4, 'cpus': 8,"
                    "'memoryTotalBytes': 2048,"
                    "'socket': os.environ.get('RIG_DOCKER_SSH_HOST', 'local')"
                    "}))\n"
                )
            os.chmod(binary, 0o755)
            permissions = {
                "read": {"workspace": True},
                "infra": {"enabled": True, "docker": True},
                "ssh": {
                    "enabled": True,
                    "host": "vps",
                    "port": 2222,
                    "user": "admin",
                    "workspace": "/srv/app",
                    "exec": True,
                },
            }
            with patch.dict(os.environ, docker):
                specs = build_workspace_tools(root, permissions)
            tool = next(
                spec.tool for spec in specs if spec.tool.name == "docker_overview"
            )
            result = await tool.ainvoke({})
            self.assertIn("Docker vps", result)
            self.assertIn("ssh://admin@vps", result)
            self.assertEqual(
                docker_ssh_env(ssh_target(permissions))[
                    "RIG_DOCKER_SSH_PORT"
                ],
                "2222",
            )

    async def test_docker_tools_need_remote_commands_for_an_ssh_target(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            docker = self.fake_binaries(
                bin_dir,
                (
                    "rig-docker-overview",
                    "rig-docker-containers",
                    "rig-docker-inspect",
                    "rig-docker-logs",
                    "rig-docker-stats",
                    "rig-docker-images",
                    "rig-docker-networks",
                    "rig-docker-volumes",
                ),
                "{'containers':[],'total':0}",
            )
            permissions = {
                "read": {"workspace": True},
                "infra": {"enabled": True, "docker": True},
                "ssh": {
                    "enabled": True,
                    "host": "vps",
                    "port": 22,
                    "user": "admin",
                    "workspace": "/srv/app",
                    "exec": False,
                },
            }
            with patch.dict(os.environ, docker):
                specs = build_workspace_tools(root, permissions)
            tool = next(
                spec.tool for spec in specs if spec.tool.name == "docker_containers"
            )
            with self.assertRaises(ToolException) as caught:
                await tool.ainvoke({"all": True, "limit": 10})
            self.assertIn("ssh_exec", str(caught.exception))

    def test_infra_switches_are_conservative(self) -> None:
        self.assertEqual(infra_access(None), (False, False))
        self.assertEqual(infra_access({"infra": {"docker": True}}), (False, False))
        self.assertEqual(
            infra_access({"infra": {"enabled": True, "docker": "yes"}}),
            (True, False),
        )
        self.assertEqual(
            infra_access({"infra": {"enabled": True, "docker": True}}),
            (True, True),
        )


class ExecToolTests(unittest.IsolatedAsyncioTestCase):
    def fake_exec(self, directory: str) -> str:
        binary = os.path.join(directory, "rig-run-command")
        with open(binary, "w", encoding="utf-8") as handle:
            handle.write(
                "#!/usr/bin/env python3\n"
                "import json\n"
                "print(json.dumps({'type':'start','argv':['fake']}))\n"
                "print(json.dumps({'type':'output','stream':'stdout','data':'hello\\n'}))\n"
                "print(json.dumps({'type':'exit','exitCode':0,'truncated':False,"
                "'timedOut':False,'durationMs':3}))\n"
            )
        os.chmod(binary, 0o755)
        return binary

    def test_read_only_docker_commands_are_recognised(self) -> None:
        for argv in (
            ["docker", "ps"],
            ["docker", "ps", "-a"],
            ["docker", "stats", "--no-stream"],
            ["docker", "inspect", "web"],
            ["docker", "logs", "web"],
            ["docker", "container", "ls"],
            ["docker", "image", "inspect", "app"],
            ["docker", "network", "ls"],
            ["docker", "compose", "ps"],
            ["docker", "compose", "logs", "gateway"],
        ):
            self.assertTrue(docker_read_only(argv), argv)
        for argv in (
            ["docker"],
            ["docker", "rm", "web"],
            ["docker", "compose", "down"],
            ["docker", "network", "rm", "checkout"],
            ["kubectl", "get", "pods"],
        ):
            self.assertFalse(docker_read_only(argv), argv)

    def test_command_risk_follows_the_docker_switch(self) -> None:
        enabled = {"infra": {"enabled": True, "docker": True}}
        disabled = {"infra": {"enabled": True, "docker": False}}
        self.assertEqual(command_risk(["docker", "ps"], enabled), "read")
        self.assertEqual(command_risk(["docker", "ps"], disabled), "destructive")
        self.assertEqual(
            command_risk(["docker", "rm", "web"], enabled), "destructive"
        )
        self.assertEqual(command_risk(["git", "status"], enabled), "destructive")

    async def test_read_only_docker_runs_without_an_approval(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            requests: list[dict] = []

            async def approve(**request):
                requests.append(request)
                return {"decision": "allow", "scope": "once"}

            binary = self.fake_exec(bin_dir)
            permissions = {
                "exec": {"enabled": True, "commands": ["docker"]},
                "infra": {"enabled": True, "docker": True},
            }
            with patch.dict(os.environ, {"RIG_RUN_COMMAND_BINARY": binary}):
                tools = build_workspace_tools(root, permissions, approve=approve)
            tool = next(
                spec.tool for spec in tools if spec.tool.name == "run_command"
            )

            result = await tool.ainvoke(
                {"argv": ["docker", "ps"], "timeout_seconds": 5}
            )
            self.assertIn("exit 0", result)
            self.assertEqual(requests, [])

            await tool.ainvoke(
                {"argv": ["docker", "rm", "web"], "timeout_seconds": 5}
            )
            self.assertEqual(requests[0]["tool"], "run_command")
            self.assertEqual(requests[0]["risk"], "destructive")

    async def test_streams_output_and_saves_an_artifact(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            binary = os.path.join(bin_dir, "rig-run-command")
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write(
                    "#!/usr/bin/env python3\n"
                    "import json\n"
                    "print(json.dumps({'type':'start','argv':['fake']}))\n"
                    "print(json.dumps({'type':'output','stream':'stdout','data':'hello\\n'}))\n"
                    "print(json.dumps({'type':'exit','exitCode':0,'truncated':False,"
                    "'timedOut':False,'durationMs':3}))\n"
                )
            os.chmod(binary, 0o755)
            events: list[dict] = []
            with patch.dict(os.environ, {"RIG_RUN_COMMAND_BINARY": binary}):
                tools = build_workspace_tools(
                    root,
                    {"exec": {"enabled": True, "commands": ["fake"]}},
                    emit=events.append,
                    run_id="run_1",
                )

            tool = next(
                spec.tool for spec in tools if spec.tool.name == "run_command"
            )
            result = await tool.ainvoke(
                {"argv": ["fake", "hello"], "timeout_seconds": 5}
            )

            self.assertIn("$ fake hello", result)
            self.assertIn("exit 0", result)
            self.assertIn("hello", result)
            output = [event for event in events if event["type"] == "tool_output"]
            self.assertEqual(output[0]["delta"], "hello\n")
            artifacts = [event for event in events if event["type"] == "artifact"]
            self.assertEqual(artifacts[0]["artifact"]["runId"], "run_1")
            self.assertIn("hello", artifacts[0]["artifact"]["content"])

    async def test_refuses_a_command_outside_the_allowlist(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            binary = os.path.join(bin_dir, "rig-run-command")
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write("#!/bin/sh\nexit 1\n")
            os.chmod(binary, 0o755)
            with patch.dict(os.environ, {"RIG_RUN_COMMAND_BINARY": binary}):
                tools = build_workspace_tools(
                    root,
                    {"exec": {"enabled": True, "commands": ["git"]}},
                )
            tool = next(
                spec.tool for spec in tools if spec.tool.name == "run_command"
            )
            result = await tool.ainvoke({"argv": ["rm", "-rf", "/"]})

            self.assertIn("allowlist", result)


class WriteToolTests(unittest.IsolatedAsyncioTestCase):
    def fake_binaries(self, directory: str) -> dict[str, str]:
        write_script = (
            "#!/usr/bin/env python3\n"
            "import json, os, sys\n"
            "args = sys.argv[1:]\n"
            "content = sys.stdin.read()\n"
            "target = args[-1]\n"
            "open(os.path.join(args[args.index('--root') + 1], target), 'w').write(content)\n"
            "print(json.dumps({'path': target, 'bytes': len(content), 'created': True}))\n"
        )
        empty_script = (
            "#!/usr/bin/env python3\n"
            "import json\n"
            "print(json.dumps({}))\n"
        )
        env: dict[str, str] = {}
        for name, script in (
            ("rig-list-directory", empty_script),
            ("rig-read-file", empty_script),
            ("rig-search-workspace", empty_script),
            ("rig-write-file", write_script),
        ):
            binary = os.path.join(directory, name)
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write(script)
            os.chmod(binary, 0o755)
            key = "RIG_" + name.removeprefix("rig-").replace("-", "_").upper() + "_BINARY"
            env[key] = binary
        return env

    async def test_write_fails_closed_without_permission(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            with patch.dict(os.environ, self.fake_binaries(bin_dir)):
                specs = build_workspace_tools(root, {"write": {"workspace": False}})
            spec = next(spec for spec in specs if spec.tool.name == "write_file")
            with self.assertRaises(ToolException) as caught:
                await spec.tool.ainvoke({"path": "notes.txt", "content": "hi\n"})
            self.assertIn("request_permission", str(caught.exception))
            self.assertFalse(os.path.exists(os.path.join(root, "notes.txt")))

    async def test_request_permission_grants_write_for_the_run(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            requests: list[dict] = []

            async def approve(**request):
                requests.append(request)
                return {"decision": "allow", "scope": "forever"}

            with patch.dict(os.environ, self.fake_binaries(bin_dir)):
                specs = build_workspace_tools(
                    root,
                    {"write": {"workspace": False}, "read": {"workspace": True}},
                    approve=approve,
                )
            request = next(
                spec for spec in specs if spec.tool.name == "request_permission"
            )
            write = next(spec for spec in specs if spec.tool.name == "write_file")

            granted = await request.tool.ainvoke(
                {
                    "capability": "write",
                    "reason": "The user asked for a README",
                    "commands": [],
                }
            )
            self.assertIn("granted", granted)
            self.assertEqual(requests[0]["tool"], "request_permission")
            self.assertTrue(requests[0]["force"])
            self.assertEqual(requests[0]["permission"], {"capability": "write"})

            result = await write.tool.ainvoke(
                {"path": "notes.txt", "content": "hi\n"}
            )
            self.assertIn("notes.txt", result)
            self.assertEqual(requests[1]["tool"], "write_file")
            with open(os.path.join(root, "notes.txt"), encoding="utf-8") as handle:
                self.assertEqual(handle.read(), "hi\n")

    async def test_allowed_write_runs_and_denied_write_raises(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            requests: list[dict] = []

            async def approve(**request):
                requests.append(request)
                return {"decision": "allow", "scope": "once"}

            with patch.dict(os.environ, self.fake_binaries(bin_dir)):
                specs = build_workspace_tools(
                    root,
                    {"write": {"workspace": True}, "read": {"workspace": True}},
                    approve=approve,
                )
            spec = next(spec for spec in specs if spec.tool.name == "write_file")
            result = await spec.tool.ainvoke({"path": "notes.txt", "content": "hi\n"})

            self.assertIn("notes.txt", result)
            self.assertEqual(requests[0]["risk"], "write")
            with open(os.path.join(root, "notes.txt"), encoding="utf-8") as handle:
                self.assertEqual(handle.read(), "hi\n")

            async def deny(**request):
                return {"decision": "deny", "scope": "once"}

            with patch.dict(os.environ, self.fake_binaries(bin_dir)):
                specs = build_workspace_tools(
                    root,
                    {"write": {"workspace": True}, "read": {"workspace": True}},
                    approve=deny,
                )
            spec = next(spec for spec in specs if spec.tool.name == "write_file")
            with self.assertRaises(ToolException):
                await spec.tool.ainvoke({"path": "blocked.txt", "content": "no"})
            self.assertFalse(os.path.exists(os.path.join(root, "blocked.txt")))


if __name__ == "__main__":
    unittest.main()
