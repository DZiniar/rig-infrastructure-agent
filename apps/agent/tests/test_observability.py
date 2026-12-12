"""Tests for the read-only observability tools and their contracts."""

import json
import os
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, patch

from langchain_core.tools import ToolException

from rig_agent.agents import RIG_OBSERVABILITY_PROMPT, system_prompt
from rig_agent.observability import (
    DashboardLogInput,
    PanelInput,
    PointInput,
    RenderObservabilityInput,
    SeriesInput,
    TimeRangeError,
    _docker_lines,
    build_observability_dashboard_tools,
    build_observability_tools,
    compile_pattern,
    dashboard_spec,
    detect_level,
    docker_logs_available,
    filter_and_limit,
    observability_config,
    parse_docker_logs,
    parse_duration,
    parse_loki,
    parse_moment,
    parse_prometheus,
    resolve_range,
    summarize_logs,
    summarize_metrics,
)

NOW = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)


class TimeRangeTests(unittest.TestCase):
    def test_reads_durations_up_to_a_week(self) -> None:
        self.assertEqual(parse_duration("15m"), timedelta(minutes=15))
        self.assertEqual(parse_duration("1h"), timedelta(hours=1))
        self.assertEqual(parse_duration("7d"), timedelta(days=7))
        with self.assertRaises(TimeRangeError):
            parse_duration("8d")
        with self.assertRaises(TimeRangeError):
            parse_duration("1w")
        with self.assertRaises(TimeRangeError):
            parse_duration("0s")

    def test_reads_absolute_and_relative_moments(self) -> None:
        start, end = resolve_range("1h", "now", now=NOW)
        self.assertEqual(start, NOW - timedelta(hours=1))
        self.assertEqual(end, NOW)

        start, end = resolve_range(
            "2026-12-11T10:00:00Z",
            "2026-12-11T11:00:00+00:00",
            now=NOW,
        )
        self.assertEqual(start, datetime(2026, 12, 11, 10, tzinfo=UTC))
        self.assertEqual(end, datetime(2026, 12, 11, 11, tzinfo=UTC))

    def test_rejects_inverted_or_oversized_ranges(self) -> None:
        with self.assertRaises(TimeRangeError):
            resolve_range("1h", "2h", now=NOW)
        with self.assertRaises(TimeRangeError):
            resolve_range("2026-12-01T00:00:00Z", "2026-12-11T00:00:00Z", now=NOW)
        with self.assertRaises(TimeRangeError):
            parse_moment("yesterday", NOW)


class LogParsingTests(unittest.TestCase):
    def test_detects_levels_from_fields_prefixes_and_words(self) -> None:
        self.assertEqual(detect_level('level="ERROR" request failed'), "error")
        self.assertEqual(detect_level("[WARN] slow request"), "warn")
        self.assertEqual(detect_level("INFO started"), "info")
        self.assertEqual(detect_level("panic: nil map"), "fatal")
        self.assertEqual(detect_level("plain message"), "info")
        self.assertEqual(
            detect_level('{"service":"noise","level":"warn","message":"slow"}'),
            "warn",
        )
        # An explicit source label wins over the text.
        self.assertEqual(detect_level("error in body", "debug"), "debug")

    def test_parses_docker_timestamped_lines(self) -> None:
        payload = json.dumps(
            {
                "container": "checkout-api",
                "logs": (
                    "2026-12-11T11:59:00.123456789Z [ERROR] upstream timeout\n"
                    "2026-12-11T11:59:01Z INFO handled request\n"
                    "no timestamp here\n"
                ),
            }
        )
        lines = parse_docker_logs(payload, "checkout-api")
        self.assertEqual(len(lines), 2)
        self.assertEqual(lines[0].level, "error")
        self.assertEqual(lines[0].service, "checkout-api")
        self.assertEqual(lines[0].message, "[ERROR] upstream timeout")
        self.assertEqual(lines[1].level, "info")
        self.assertEqual(lines[0].at, datetime(2026, 12, 11, 11, 59, 0, 123456, UTC))

    def test_parses_loki_streams_and_labels(self) -> None:
        payload = {
            "status": "success",
            "data": {
                "resultType": "streams",
                "result": [
                    {
                        "stream": {"service": "edge", "level": "warn"},
                        "values": [
                            ["1765454340000000000", "cache miss"],
                            ["1765454350000000000", "cache miss"],
                        ],
                    }
                ],
            },
        }
        lines = parse_loki(payload, '{app="edge"}')
        self.assertEqual(len(lines), 2)
        self.assertEqual(lines[0].service, "edge")
        self.assertEqual(lines[0].level, "warn")
        self.assertEqual(lines[0].at, datetime.fromtimestamp(1765454340, UTC))

    def test_filters_by_level_service_pattern_and_limit(self) -> None:
        lines = parse_docker_logs(
            json.dumps(
                {
                    "container": "api",
                    "logs": (
                        "2026-12-11T11:00:00Z INFO ok\n"
                        "2026-12-11T11:01:00Z WARN slow\n"
                        "2026-12-11T11:02:00Z ERROR timeout 30s\n"
                        "2026-12-11T11:03:00Z ERROR timeout 60s\n"
                    ),
                }
            ),
            "api",
        )
        selected = filter_and_limit(
            lines,
            pattern=compile_pattern("timeout"),
            level="warn",
            service="api",
            limit=1,
        )
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0].message, "ERROR timeout 60s")

        # An invalid regex falls back to a literal substring.
        literal = filter_and_limit(
            lines,
            pattern=compile_pattern("timeout ["),
            level=None,
            service=None,
            limit=10,
        )
        self.assertEqual(literal, [])

    def test_summarizes_counts_patterns_and_exact_lines(self) -> None:
        lines = parse_docker_logs(
            json.dumps(
                {
                    "container": "api",
                    "logs": (
                        "2026-12-11T11:00:00Z ERROR timeout after 30s\n"
                        "2026-12-11T11:01:00Z ERROR timeout after 60s\n"
                        "2026-12-11T11:02:00Z INFO ready\n"
                    ),
                }
            ),
            "api",
        )
        text = summarize_logs(
            list(reversed(lines)),
            fetched=3,
            source="docker",
            start=NOW - timedelta(hours=1),
            end=NOW,
            query="api",
            pattern=None,
            level=None,
            service=None,
        )
        self.assertIn("Returned 3 of 3 fetched lines", text)
        self.assertIn("By level: info=1, error=2", text)
        self.assertIn("2x 'ERROR timeout after <n>s'", text)
        self.assertIn("2026-12-11T11:00:00+00:00 error api", text)
        self.assertIn("came from the source", text)


class DockerInvocationTests(unittest.IsolatedAsyncioTestCase):
    async def test_calls_the_standalone_binary_without_a_subcommand(self) -> None:
        calls: list[tuple[str, ...]] = []

        class FakeProcess:
            returncode = 0

            async def communicate(self) -> tuple[bytes, bytes]:
                return (
                    json.dumps(
                        {
                            "container": "web",
                            "logs": "2026-12-11T10:00:00Z INFO started\n",
                        }
                    ).encode(),
                    b"",
                )

        async def fake_exec(*argv: str, **_: object) -> FakeProcess:
            calls.append(argv)
            return FakeProcess()

        start = datetime(2026, 12, 11, 9, tzinfo=UTC)
        end = datetime(2026, 12, 11, 10, tzinfo=UTC)
        with (
            patch("rig_agent.observability.find_binary", return_value=Path("/tmp/x")),
            patch(
                "rig_agent.observability.asyncio.create_subprocess_exec",
                side_effect=fake_exec,
            ),
        ):
            lines = await _docker_lines("web", start, end)

        argv = calls[0]
        self.assertEqual(argv[1], "web")
        self.assertNotIn("logs", argv)
        self.assertIn("--since", argv)
        self.assertEqual(argv[argv.index("--since") + 1], str(int(start.timestamp())))
        self.assertEqual(argv[argv.index("--until") + 1], str(int(end.timestamp())))
        self.assertEqual(lines[0].message, "INFO started")


class MetricParsingTests(unittest.TestCase):
    def test_parses_and_sorts_prometheus_series(self) -> None:
        payload = {
            "status": "success",
            "data": {
                "resultType": "matrix",
                "result": [
                    {
                        "metric": {
                            "__name__": "http_requests_total",
                            "job": "api",
                            "instance": "10.0.0.1:8080",
                        },
                        "values": [[1765454400, "12"], [1765454340, "10"]],
                    },
                    {
                        "metric": {"__name__": "up", "job": "api"},
                        "values": [[1765454340, "NaN"]],
                    },
                ],
            },
        }
        series = parse_prometheus(payload, 6)
        self.assertEqual(len(series), 1)
        self.assertEqual(
            series[0].name, 'http_requests_total{job="api", instance="10.0.0.1:8080"}'
        )
        self.assertEqual([value for _, value in series[0].points], [10.0, 12.0])

    def test_metric_summary_carries_exact_points(self) -> None:
        series = parse_prometheus(
            {
                "status": "success",
                "data": {
                    "resultType": "matrix",
                    "result": [
                        {
                            "metric": {"__name__": "cpu", "job": "api"},
                            "values": [[1765454340, "1.5"], [1765454400, "2.5"]],
                        }
                    ],
                },
            },
            6,
        )
        text = summarize_metrics(
            series,
            source="prometheus",
            start=NOW - timedelta(hours=1),
            end=NOW,
            query="cpu",
            step="1m",
        )
        self.assertIn("last 2.5, min 1.5, max 2.5, mean 2", text)
        payload = json.loads(text.splitlines()[-2])
        self.assertEqual(payload["series"][0]["points"][0][1], 1.5)


class ConfigTests(unittest.TestCase):
    def test_permissions_block_wins_over_the_environment(self) -> None:
        permissions = {
            "observability": {
                "enabled": True,
                "loki": {"url": "https://logs.example.com/", "orgId": "team"},
                "prometheus": {"url": "https://prom.example.com"},
            }
        }
        with patch.dict(
            os.environ,
            {
                "RIG_LOKI_URL": "http://localhost:3100",
                "RIG_LOKI_TOKEN": "secret",
            },
            clear=True,
        ):
            config = observability_config(permissions)
        self.assertEqual(config.loki_url, "https://logs.example.com")
        self.assertEqual(config.loki_org_id, "team")
        self.assertEqual(config.prometheus_url, "https://prom.example.com")
        self.assertEqual(config.loki_token, "secret")
        self.assertEqual(config.sources, ["loki", "prometheus"])

    def test_environment_is_a_fallback_and_invalid_urls_are_dropped(self) -> None:
        with patch.dict(
            os.environ,
            {
                "RIG_LOKI_URL": "http://localhost:3100/",
                "RIG_PROMETHEUS_URL": "ftp://nope",
            },
            clear=True,
        ):
            config = observability_config({"observability": {"enabled": False}})
        self.assertEqual(config.loki_url, "http://localhost:3100")
        self.assertIsNone(config.prometheus_url)
        self.assertIsNone(
            observability_config(
                {
                    "observability": {
                        "enabled": True,
                        "loki": {"url": "http://user:pass@host"},
                    }
                }
            ).loki_url
        )

    def test_docker_logs_need_the_docker_switch(self) -> None:
        self.assertFalse(docker_logs_available({}))
        self.assertFalse(
            docker_logs_available({"infra": {"enabled": True, "docker": False}})
        )


def tools_by_name(permissions: dict | None) -> tuple[dict, list[str]]:
    tools, sources = build_observability_tools(permissions)
    return {tool.name: tool for tool in tools}, sources


LOKI_PAYLOAD = {
    "status": "success",
    "data": {
        "result": [
            {
                "stream": {"service": "checkout-api", "level": "error"},
                "values": [
                    ["1765454340000000000", "upstream timeout after 30s"],
                    ["1765454339000000000", "upstream timeout after 60s"],
                ],
            }
        ]
    },
}


class ToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_sources_are_listed(self) -> None:
        with patch.dict(
            os.environ,
            {"RIG_LOKI_URL": "http://localhost:3100"},
            clear=True,
        ):
            tools, sources = tools_by_name(None)
        text = await tools["observability_sources"].arun({})
        self.assertEqual(sources, ["loki"])
        self.assertIn("Loki: http://localhost:3100", text)
        self.assertIn("Prometheus: not configured", text)

    async def test_loki_query_returns_patterns_and_exact_lines(self) -> None:
        with patch.dict(
            os.environ,
            {"RIG_LOKI_URL": "http://localhost:3100", "RIG_LOKI_TOKEN": "t"},
            clear=True,
        ):
            tools, _ = tools_by_name(None)
            get = AsyncMock(return_value=LOKI_PAYLOAD)
            with patch("rig_agent.observability._get_json", get):
                text = await tools["observability_logs"].arun(
                    {
                        "source": "loki",
                        "query": '{app="checkout-api"}',
                        "since": "1h",
                        "pattern": "timeout",
                        "level": "warn",
                    }
                )
        _url, params, headers, name = get.await_args.args
        self.assertEqual(_url, "http://localhost:3100/loki/api/v1/query_range")
        self.assertEqual(params["query"], '{app="checkout-api"}')
        self.assertEqual(headers["Authorization"], "Bearer t")
        self.assertEqual(name, "Loki")
        self.assertIn("Returned 2 of 2 fetched lines", text)
        self.assertIn("upstream timeout after 30s", text)

    async def test_metrics_query_returns_series_json(self) -> None:
        payload = {
            "status": "success",
            "data": {
                "result": [
                    {
                        "metric": {"__name__": "rate", "job": "api"},
                        "values": [[1765454340, "1"], [1765454400, "2"]],
                    }
                ]
            },
        }
        with patch.dict(
            os.environ,
            {"RIG_PROMETHEUS_URL": "http://localhost:9090"},
            clear=True,
        ):
            tools, _ = tools_by_name(None)
            get = AsyncMock(return_value=payload)
            with patch("rig_agent.observability._get_json", get):
                text = await tools["observability_metrics"].arun(
                    {"query": "rate(x[5m])", "since": "1h", "step": "1m"}
                )
        self.assertIn("Series: 1", text)
        self.assertIn('"points":[[1765454340.0,1.0]', text)

    async def test_metrics_reject_a_step_that_is_too_fine(self) -> None:
        with patch.dict(
            os.environ,
            {"RIG_PROMETHEUS_URL": "http://localhost:9090"},
            clear=True,
        ):
            tools, _ = tools_by_name(None)
        with self.assertRaises(ToolException):
            await tools["observability_metrics"].arun(
                {"query": "up", "since": "7d", "step": "15s"}
            )

    async def test_unconfigured_sources_fail_closed(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            tools, sources = tools_by_name(None)
        self.assertEqual(sources, [])
        with self.assertRaises(ToolException):
            await tools["observability_metrics"].arun({"query": "up"})
        with self.assertRaises(ToolException):
            await tools["observability_logs"].arun({"source": "docker", "query": "web"})

    async def test_docker_source_requires_a_selector(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            tools, _ = tools_by_name(None)
        with self.assertRaises(ToolException):
            await tools["observability_logs"].arun(
                {"source": "loki", "query": "not a selector"}
            )


class DashboardTests(unittest.IsolatedAsyncioTestCase):
    def payload(self, **overrides):
        values = {
            "id": "obs-api",
            "title": "checkout-api",
            "source": "loki",
            "range_from": 1765454340,
            "range_to": 1765457940,
            "panels": [
                PanelInput(
                    id="requests",
                    title="Requests",
                    unit="rpm",
                    kind="line",
                    headline="12",
                    series=[
                        SeriesInput(
                            name="api",
                            points=[
                                PointInput(t=1765454400, v=12),
                                PointInput(t=1765454340, v=10),
                            ],
                        )
                    ],
                )
            ],
            "logs": [
                DashboardLogInput(
                    timestamp=1765454340,
                    level="error",
                    service="checkout-api",
                    message="upstream timeout",
                    labels={"host": "api-1"},
                )
            ],
        }
        values.update(overrides)
        return RenderObservabilityInput(**values)

    def test_builds_the_wire_spec_and_sorts_points(self) -> None:
        spec = dashboard_spec(self.payload())
        self.assertEqual(spec["id"], "obs-api")
        self.assertEqual(spec["range"], {"from": 1765454340000, "to": 1765457940000})
        self.assertEqual(
            [point["t"] for point in spec["panels"][0]["series"][0]["points"]],
            [1765454340000, 1765454400000],
        )
        self.assertEqual(spec["logs"][0]["labels"], {"host": "api-1"})

    def test_accepts_iso_and_generates_a_safe_id(self) -> None:
        spec = dashboard_spec(
            self.payload(
                id=None,
                range_from="2026-12-11T10:00:00Z",
                range_to="2026-12-11T11:00:00Z",
            )
        )
        self.assertRegex(spec["id"], r"^obs-[0-9a-f]{8}$")
        self.assertEqual(spec["range"]["to"] - spec["range"]["from"], 3_600_000)

    def test_rejects_an_inverted_range(self) -> None:
        with self.assertRaises(ToolException):
            dashboard_spec(self.payload(range_from=2, range_to=1))

    async def test_renders_emits_and_replaces_the_same_id(self) -> None:
        events: list[dict] = []
        tools = build_observability_dashboard_tools(events.append, [])
        render, read = tools
        args = {
            "title": "checkout-api",
            "source": "loki",
            "range_from": 1765454340,
            "range_to": 1765457940,
            "panels": [
                {
                    "id": "requests",
                    "title": "Requests",
                    "unit": "rpm",
                    "series": [{"name": "api", "points": [{"t": 1765454340, "v": 10}]}],
                }
            ],
            "logs": [],
        }
        first = await render.arun({**args, "id": "obs-api"})
        second = await render.arun({**args, "id": "obs-api", "title": "checkout-api 2"})
        self.assertIn("checkout-api", first)
        self.assertIn("checkout-api 2", second)
        self.assertEqual(len(events), 2)
        self.assertEqual(events[1]["type"], "observability")
        saved = json.loads(await read.arun({}))
        self.assertEqual(saved["count"], 1)
        self.assertEqual(saved["dashboards"][0]["title"], "checkout-api 2")

    async def test_read_returns_an_empty_note(self) -> None:
        _, read = build_observability_dashboard_tools()
        saved = json.loads(await read.arun({"title": "nope"}))
        self.assertEqual(saved["count"], 0)
        self.assertIn("No saved observability dashboards", saved["note"])


class PromptTests(unittest.TestCase):
    def test_prompt_names_the_available_sources(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            charts=True,
            observability_sources=["loki", "docker"],
        )
        self.assertIn(RIG_OBSERVABILITY_PROMPT.format(sources="loki, docker"), prompt)

    def test_prompt_says_when_nothing_is_configured(self) -> None:
        prompt = system_prompt(
            tools_available=True,
            charts=True,
            observability_sources=[],
        )
        self.assertIn("none configured yet", prompt)


if __name__ == "__main__":
    unittest.main()
