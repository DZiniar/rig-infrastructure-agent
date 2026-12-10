"""Unit tests for the pure helpers around the Rig agent service."""

import json
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from rig_agent.agents import (
    RIG_CHART_PROMPT,
    RIG_EXTERNAL_ONLY_PROMPT,
    RIG_EXTERNAL_READ_PROMPT,
    RIG_NO_TOOLS_PROMPT,
    RIG_SSH_PROMPT,
    RIG_TOOLS_PROMPT,
    project_context,
    system_prompt,
)
from rig_agent.app import (
    PermissionsContext,
    _is_loopback,
    chunk_text,
    chunk_usage,
    encode,
    tool_args,
    tool_detail,
)
from rig_agent.tools import (
    build_workspace_tools,
    check_ssh_target,
    exec_commands,
    infra_access,
    read_permissions,
    ssh_target,
    validate_argv,
    write_permissions,
)
from langchain_core.tools import ToolException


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

    def test_infra_and_docker_prompts(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            workspace_read=False,
            infra_enabled=True,
            docker_enabled=True,
        )
        self.assertIn("infra_overview", prompt)
        self.assertIn("docker_containers", prompt)

    def test_chart_prompt_with_and_without_workspace_tools(self) -> None:
        prompt = system_prompt(tools_available=True, charts=True)
        self.assertIn(RIG_CHART_PROMPT, prompt)

        no_folder = system_prompt(tools_available=False, charts=True)
        self.assertIn(RIG_CHART_PROMPT, no_folder)
        self.assertIn(RIG_NO_TOOLS_PROMPT, no_folder)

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
            ["git", "docker"],
        )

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
            binary = os.path.join(bin_dir, "rig-ssh")
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write(
                    "#!/usr/bin/env python3\n"
                    "import json\n"
                    "print(json.dumps({'path':'.','entries':[{'name':'README.md','path':'README.md','type':'file','size':5}]}))\n"
                )
            os.chmod(binary, 0o755)
            permissions = {
                "ssh": {
                    "enabled": True,
                    "host": "deploy.example.com",
                    "port": 22,
                    "user": "rig",
                    "workspace": "/srv/app",
                }
            }
            with patch.dict(os.environ, {"RIG_SSH_BINARY": binary}):
                specs = build_workspace_tools(root, permissions)
            names = {spec.tool.name for spec in specs}
            self.assertIn("ssh_list_directory", names)
            self.assertNotIn("ssh_write_file", names)
            self.assertNotIn("ssh_run_command", names)
            tool = next(
                spec.tool for spec in specs if spec.tool.name == "ssh_list_directory"
            )
            result = await tool.ainvoke({"path": "."})
            self.assertIn("README.md", result)

    async def test_checks_a_target_with_the_fake_binary(self) -> None:
        with tempfile.TemporaryDirectory() as bin_dir:
            binary = os.path.join(bin_dir, "rig-ssh")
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
            with patch.dict(os.environ, {"RIG_SSH_BINARY": binary}):
                data, error = await check_ssh_target(target)

            self.assertIsNone(error)
            self.assertEqual(data["root"], "/srv/app")
            self.assertIn("check", data["argv"])
            self.assertIn("--workspace", data["argv"])


class InfraToolTests(unittest.IsolatedAsyncioTestCase):
    def fake_binary(self, directory: str, name: str, payload: str) -> str:
        binary = os.path.join(directory, name)
        with open(binary, "w", encoding="utf-8") as handle:
            handle.write(
                "#!/usr/bin/env python3\n"
                "import json, sys\n"
                f"print(json.dumps({payload}))\n"
            )
        os.chmod(binary, 0o755)
        return binary

    async def test_host_inventory_tools_are_read_only_and_gated(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            infra = self.fake_binary(
                bin_dir,
                "rig-infra",
                "{'hostname':'rig','os':'Linux','kernel':'6.12','arch':'x86_64',"
                "'uptimeSeconds':3600,'cpus':4,'load':{'one':0.5,'five':0.4,"
                "'fifteen':0.3},'memory':{'totalBytes':100,'usedBytes':50,"
                "'availableBytes':50,'usedPercent':50},'diskTotalBytes':1000,"
                "'diskFreeBytes':500}"
            )
            permissions = {"read": {"workspace": True}, "infra": {"enabled": True}}
            with patch.dict(os.environ, {"RIG_INFRA_BINARY": infra}):
                specs = build_workspace_tools(root, permissions)

            names = {spec.tool.name for spec in specs}
            self.assertIn("infra_overview", names)
            self.assertIn("infra_ports", names)
            self.assertNotIn("docker_overview", names)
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
            docker = self.fake_binary(
                bin_dir,
                "rig-docker",
                "{'containers':[{'id':'0123456789ab','name':'web','image':'web:1',"
                "'state':'running','status':'Up 2 hours (healthy)',"
                "'health':'healthy','ports':[{'privatePort':80,"
                "'publicPort':8080,'type':'tcp'}]}],'total':1}",
            )
            permissions = {"read": {"workspace": True}, "infra": {"enabled": True}}
            with patch.dict(os.environ, {"RIG_DOCKER_BINARY": docker}):
                disabled = build_workspace_tools(root, permissions)
            self.assertNotIn(
                "docker_containers", {spec.tool.name for spec in disabled}
            )

            permissions["infra"]["docker"] = True
            with patch.dict(os.environ, {"RIG_DOCKER_BINARY": docker}):
                specs = build_workspace_tools(root, permissions)
            self.assertIn("docker_containers", {spec.tool.name for spec in specs})
            tool = next(
                spec.tool for spec in specs if spec.tool.name == "docker_containers"
            )
            result = await tool.ainvoke({"all": True, "limit": 10})
            self.assertIn("web", result)
            self.assertIn("running", result)
            self.assertIn("healthy", result)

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
    async def test_streams_output_and_saves_an_artifact(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            binary = os.path.join(bin_dir, "rig-exec")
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
            with patch.dict(os.environ, {"RIG_EXEC_BINARY": binary}):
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
            binary = os.path.join(bin_dir, "rig-exec")
            with open(binary, "w", encoding="utf-8") as handle:
                handle.write("#!/bin/sh\nexit 1\n")
            os.chmod(binary, 0o755)
            with patch.dict(os.environ, {"RIG_EXEC_BINARY": binary}):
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
    def fake_binary(self, directory: str) -> str:
        binary = os.path.join(directory, "rig-fs")
        with open(binary, "w", encoding="utf-8") as handle:
            handle.write(
                "#!/usr/bin/env python3\n"
                "import json, os, sys\n"
                "args = sys.argv[1:]\n"
                "if args[0] != 'write':\n"
                "    sys.stderr.write('not found')\n"
                "    sys.exit(2)\n"
                "content = sys.stdin.read()\n"
                "target = args[-1]\n"
                "open(os.path.join(args[args.index('--root') + 1], target), 'w').write(content)\n"
                "print(json.dumps({'path': target, 'bytes': len(content), 'created': True}))\n"
            )
        os.chmod(binary, 0o755)
        return binary

    async def test_write_is_absent_without_permission(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            with patch.dict(os.environ, {"RIG_FS_BINARY": self.fake_binary(bin_dir)}):
                specs = build_workspace_tools(root, {"write": {"workspace": False}})
            self.assertFalse(any(spec.tool.name == "write_file" for spec in specs))

    async def test_allowed_write_runs_and_denied_write_raises(self) -> None:
        with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as bin_dir:
            requests: list[dict] = []

            async def approve(**request):
                requests.append(request)
                return {"decision": "allow", "scope": "once"}

            with patch.dict(os.environ, {"RIG_FS_BINARY": self.fake_binary(bin_dir)}):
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

            with patch.dict(os.environ, {"RIG_FS_BINARY": self.fake_binary(bin_dir)}):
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
