"""Read-only observability tools for the Rig agent.

The agent can scan logs and metrics from three places:

* **Loki** — `POST`-free LogQL queries over `GET /loki/api/v1/query_range`.
* **Prometheus** — PromQL range queries over `GET /api/v1/query_range`.
* **Docker** — the local daemon through `rig-docker-logs --since/--until`.

URLs come from the project's `.rig/permissions.json` observability block, with
a host-level fallback in `RIG_LOKI_URL` / `RIG_PROMETHEUS_URL`. Tokens live in
the agent host environment (`RIG_LOKI_TOKEN`, `RIG_PROMETHEUS_TOKEN`), never in
the project file. Every endpoint is validated once, requests are GET-only,
redirects are not followed and responses are capped.

Results are returned as compact, model-readable summaries: counts by level and
service, the most repeated message patterns and a bounded set of exact lines.
Prometheus series travel as JSON so the model can draw a chart without
inventing values.
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
import uuid
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

import httpx
from langchain_core.tools import BaseTool, StructuredTool, ToolException
from pydantic import BaseModel, Field, StringConstraints

from .tools import find_binary, infra_access

DOCKER_LOGS_BINARY = "rig-docker-logs"

LOKI_PATH = "/loki/api/v1/query_range"
PROMETHEUS_PATH = "/api/v1/query_range"

MAX_RANGE = timedelta(days=7)
MAX_LOGS = 500
MAX_POINTS = 240
MAX_SERIES = 6
MAX_PATTERN = 200
MAX_RESPONSE_BYTES = 2_000_000
HTTP_TIMEOUT = 10.0
DOCKER_TIMEOUT = 20.0
MAX_SUMMARY_CHARS = 24_000

LEVELS = ("debug", "info", "warn", "error", "fatal")
LEVEL_RANK = {level: rank for rank, level in enumerate(LEVELS)}
LEVEL_ALIASES = {
    "trace": "debug",
    "debug": "debug",
    "info": "info",
    "information": "info",
    "notice": "info",
    "warn": "warn",
    "warning": "warn",
    "error": "error",
    "err": "error",
    "exception": "error",
    "critical": "fatal",
    "crit": "fatal",
    "fatal": "fatal",
    "panic": "fatal",
    "emerg": "fatal",
    "alert": "fatal",
}

DURATION_RE = re.compile(r"^(?P<count>\d{1,4})(?P<unit>[smhd])$")
DOCKER_TIME_RE = re.compile(
    r"^(?P<time>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}"
    r"(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2}))\s?(?P<message>.*)$"
)
LEVEL_FIELD_RE = re.compile(
    r"""(?ix)
    (?:^|[\[\s"',])
    (?:level|severity|lvl)["']?\s*[=:]\s*["']?(?P<level>[a-z]+)
    """
)
LEVEL_PREFIX_RE = re.compile(
    r"""(?ix)
    ^\s*[\[(<]?
    (?P<level>trace|debug|info|notice|warn|warning|error|err|critical|crit|fatal|panic|emerg|alert)
    (?:[\])>:\s-]|$)
    """
)
UUID_RE = re.compile(
    r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b",
    re.IGNORECASE,
)
HEX_RE = re.compile(r"\b(?:0x)?[0-9a-f]{8,}\b", re.IGNORECASE)
NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")
SPACE_RE = re.compile(r"\s+")
DOCKER_REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")

LOKI_SERVICE_KEYS = (
    "service_name",
    "service",
    "app",
    "app_name",
    "container",
    "container_name",
    "job",
)


class TimeRangeError(ValueError):
    """A range or timestamp the agent cannot interpret."""


@dataclass(frozen=True)
class ObservabilityConfig:
    """The endpoints this project may read, after validation."""

    loki_url: str | None
    loki_org_id: str | None
    loki_token: str | None
    prometheus_url: str | None
    prometheus_token: str | None

    @property
    def sources(self) -> list[str]:
        return [
            name
            for name, value in (
                ("loki", self.loki_url),
                ("prometheus", self.prometheus_url),
            )
            if value
        ]


@dataclass(frozen=True)
class LogLine:
    """One normalized log line from Loki or Docker."""

    at: datetime
    level: str
    service: str
    message: str
    labels: dict[str, str]


@dataclass(frozen=True)
class Series:
    """One metric series with ordered points."""

    name: str
    points: list[tuple[datetime, float]]


def _endpoint(value: Any) -> str | None:
    """One http(s) base URL, without credentials, query or fragment."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or len(text) > 512:
        return None
    try:
        parts = urlsplit(text)
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if parts.username or parts.password or parts.query or parts.fragment:
        return None
    return text.rstrip("/")


def _env_endpoint(name: str) -> str | None:
    return _endpoint(os.getenv(name, ""))


def observability_config(permissions: dict[str, Any] | None) -> ObservabilityConfig:
    """Resolve endpoints from the permissions file and the host environment.

    An `enabled: true` block in the project file wins over the environment. The
    environment is a host-wide fallback for people who run the agent service
    themselves and do not want to edit every project file.
    """
    block: dict[str, Any] = {}
    if isinstance(permissions, dict):
        candidate = permissions.get("observability")
        if isinstance(candidate, dict) and candidate.get("enabled") is True:
            block = candidate

    def nested(name: str) -> dict[str, Any]:
        value = block.get(name)
        return value if isinstance(value, dict) else {}

    loki = nested("loki")
    prometheus = nested("prometheus")
    return ObservabilityConfig(
        loki_url=_endpoint(loki.get("url")) or _env_endpoint("RIG_LOKI_URL"),
        loki_org_id=(
            str(loki.get("orgId") or os.getenv("RIG_LOKI_ORG_ID") or "").strip() or None
        ),
        loki_token=os.getenv("RIG_LOKI_TOKEN") or None,
        prometheus_url=_endpoint(prometheus.get("url"))
        or _env_endpoint("RIG_PROMETHEUS_URL"),
        prometheus_token=os.getenv("RIG_PROMETHEUS_TOKEN") or None,
    )


def docker_logs_available(permissions: dict[str, Any] | None) -> bool:
    """Docker logs need the existing `infra.docker` switch and the binary."""
    enabled, docker = infra_access(permissions)
    return enabled and docker and find_binary(DOCKER_LOGS_BINARY) is not None


def parse_duration(value: str) -> timedelta:
    """`15m`, `1h`, `24h`, `7d`; nothing longer than a week."""
    match = DURATION_RE.match((value or "").strip().lower())
    if not match:
        raise TimeRangeError(
            f"Could not read duration {value!r}; use a value such as 15m, 1h or 7d."
        )
    count = int(match.group("count"))
    unit = match.group("unit")
    seconds = {"s": 1, "m": 60, "h": 3600, "d": 86400}[unit]
    span = timedelta(seconds=count * seconds)
    if span < timedelta(seconds=1):
        raise TimeRangeError("A duration must be at least one second.")
    if span > MAX_RANGE:
        raise TimeRangeError("A range cannot be longer than 7 days.")
    return span


def parse_moment(value: str, now: datetime) -> datetime:
    """An absolute ISO timestamp, a relative duration ending now, or `now`."""
    text = (value or "").strip()
    lowered = text.lower()
    if lowered in ("", "now"):
        return now
    if DURATION_RE.match(lowered):
        return now - parse_duration(lowered)
    try:
        parsed = datetime.fromisoformat(text.replace("z", "+00:00"))
    except ValueError as exc:
        raise TimeRangeError(
            f"Could not read time {value!r}; use RFC3339 or a duration such as 1h."
        ) from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def resolve_range(
    since: str,
    until: str,
    now: datetime | None = None,
) -> tuple[datetime, datetime]:
    """Both ends of a range, validated before any request is made."""
    moment = (now or datetime.now(UTC)).astimezone(UTC)
    start = parse_moment(since, moment)
    end = parse_moment(until, moment)
    if end <= start:
        raise TimeRangeError("`until` must be later than `since`.")
    if end - start > MAX_RANGE:
        raise TimeRangeError("A range cannot be longer than 7 days.")
    return start, end


def detect_level(text: str, hint: str | None = None) -> str:
    """A best-effort level: explicit field first, then a leading word."""
    if hint:
        alias = LEVEL_ALIASES.get(hint.strip().lower())
        if alias:
            return alias
    field = LEVEL_FIELD_RE.search(text)
    if field:
        alias = LEVEL_ALIASES.get(field.group("level").strip().lower())
        if alias:
            return alias
    prefix = LEVEL_PREFIX_RE.search(text)
    if prefix:
        alias = LEVEL_ALIASES.get(prefix.group("level").strip().lower())
        if alias:
            return alias
    lowered = text.lower()
    for word, level in (
        ("panic", "fatal"),
        ("fatal", "fatal"),
        ("critical", "fatal"),
        ("error", "error"),
        ("failed", "error"),
        ("warning", "warn"),
        ("debug", "debug"),
    ):
        if re.search(rf"\b{word}\b", lowered):
            return level
    return "info"


def compile_pattern(pattern: str | None) -> re.Pattern[str] | None:
    """A regular expression, or a literal substring when the regex is invalid."""
    text = (pattern or "").strip()
    if not text:
        return None
    if len(text) > MAX_PATTERN:
        raise ValueError(f"A pattern cannot be longer than {MAX_PATTERN} characters.")
    try:
        return re.compile(text, re.IGNORECASE)
    except re.error:
        return re.compile(re.escape(text), re.IGNORECASE)


def normalize_message(message: str) -> str:
    """A short template: ids and numbers become placeholders."""
    text = UUID_RE.sub("<id>", message)
    text = HEX_RE.sub("<hex>", text)
    text = NUMBER_RE.sub("<n>", text)
    text = SPACE_RE.sub(" ", text).strip()
    return text[:160]


def filter_and_limit(
    lines: list[LogLine],
    *,
    pattern: re.Pattern[str] | None,
    level: str | None,
    service: str | None,
    limit: int,
) -> list[LogLine]:
    """Apply the agent's filters, newest first, and cap the result."""
    minimum = LEVEL_RANK.get(level or "", 0)
    needle = (service or "").strip().lower()
    selected: list[LogLine] = []
    for line in lines:
        if LEVEL_RANK.get(line.level, 0) < minimum:
            continue
        if needle and needle not in line.service.lower():
            continue
        if pattern and not pattern.search(f"{line.service} {line.message}"):
            continue
        selected.append(line)
    selected.sort(key=lambda item: item.at, reverse=True)
    return selected[:limit]


def summarize_logs(
    lines: list[LogLine],
    *,
    fetched: int,
    source: str,
    start: datetime,
    end: datetime,
    query: str,
    pattern: str | None,
    level: str | None,
    service: str | None,
) -> str:
    """The compact answer the model reads after a log query."""
    counts = Counter(line.level for line in lines)
    services = Counter(line.service for line in lines)
    templates: Counter[str] = Counter(normalize_message(line.message) for line in lines)

    header = [
        (
            f"Observability logs — {source}, {start.isoformat()} → {end.isoformat()} "
            f"({_human_span(end - start)})."
        ),
        f"Query: {query.strip() or '(none)'}",
        (
            f"Filters: pattern={pattern!r}, level>={level or 'any'}, "
            f"service={service or 'any'}."
        ),
        f"Returned {len(lines)} of {fetched} fetched lines (limit {MAX_LOGS}).",
    ]
    if counts:
        header.append(
            "By level: "
            + ", ".join(f"{name}={counts[name]}" for name in LEVELS if counts[name])
            + "."
        )
    if services:
        header.append(
            "By service: "
            + ", ".join(f"{name}={count}" for name, count in services.most_common(6))
            + "."
        )
    if templates:
        examples: dict[str, LogLine] = {}
        for line in lines:
            examples.setdefault(normalize_message(line.message), line)
        header.append("Top message patterns:")
        for template, count in templates.most_common(5):
            example = examples[template]
            header.append(
                f"  {count}x {template!r} ({example.service}, "
                f"{example.at.isoformat()}, {example.level})"
            )

    if lines:
        header.append("Lines (newest first, exact text):")
        for line in lines[:40]:
            message = SPACE_RE.sub(" ", line.message).strip()[:400]
            header.append(
                f"  {line.at.isoformat()} {line.level} {line.service} {message}"
            )
        if len(lines) > 40:
            header.append(f"  … {len(lines) - 40} older lines not shown.")

    header.append(
        "Every value above came from the source. Do not infer lines or numbers "
        "that are not listed; say which source and range the answer covers."
    )
    return _clip("\n".join(header), MAX_SUMMARY_CHARS)


def summarize_metrics(
    series: list[Series],
    *,
    source: str,
    start: datetime,
    end: datetime,
    query: str,
    step: str,
) -> str:
    """Stats plus a JSON payload the model can chart without guessing."""
    lines = [
        (
            f"Observability metrics — {source}, {start.isoformat()} → {end.isoformat()} "
            f"({_human_span(end - start)}), step {step}."
        ),
        f"Query: {query.strip() or '(none)'}",
        f"Series: {len(series)} (max {MAX_SERIES}).",
    ]
    for item in series:
        values = [value for _, value in item.points]
        if not values:
            lines.append(f"- {item.name}: no data")
            continue
        lines.append(
            f"- {item.name}: last {_number(values[-1])}, min {_number(min(values))}, "
            f"max {_number(max(values))}, mean {_number(sum(values) / len(values))}, "
            f"{len(values)} points"
        )
    payload = {
        "series": [
            {
                "name": item.name,
                "points": [
                    [round(at.timestamp(), 3), value] for at, value in item.points
                ],
            }
            for item in series
        ]
    }
    lines.append(
        "Series JSON (points are [unix seconds, value]; use these exact values):"
    )
    lines.append(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
    lines.append(
        "Every value above came from the source. Do not infer missing points; "
        "say which source, query and range the answer covers."
    )
    return _clip("\n".join(lines), MAX_SUMMARY_CHARS)


def parse_docker_logs(payload: str, container: str) -> list[LogLine]:
    """Parse `rig-docker-logs --timestamps` output into normalized lines."""
    try:
        data = json.loads(payload)
    except json.JSONDecodeError as exc:
        raise ToolException("The Docker log tool returned invalid JSON.") from exc
    if not isinstance(data, dict):
        raise ToolException("The Docker log tool returned an unexpected payload.")
    text = data.get("logs")
    if not isinstance(text, str):
        return []
    name = str(data.get("container") or container)
    lines: list[LogLine] = []
    for raw in text.splitlines():
        if not raw.strip():
            continue
        match = DOCKER_TIME_RE.match(raw)
        if match:
            try:
                at = datetime.fromisoformat(match.group("time").replace("z", "+00:00"))
            except ValueError:
                continue
            message = match.group("message")
        else:
            continue
        lines.append(
            LogLine(
                at=at.astimezone(UTC),
                level=detect_level(message),
                service=name,
                message=message,
                labels={},
            )
        )
    return lines


def parse_loki(payload: dict[str, Any], query: str) -> list[LogLine]:
    """Normalize Loki streams into `LogLine`s."""
    data = payload.get("data")
    if not isinstance(data, dict):
        raise ToolException("Loki returned no data object.")
    streams = data.get("result")
    if not isinstance(streams, list):
        return []
    lines: list[LogLine] = []
    for stream in streams:
        if not isinstance(stream, dict):
            continue
        labels = stream.get("stream")
        labels = labels if isinstance(labels, dict) else {}
        service = ""
        for key in LOKI_SERVICE_KEYS:
            value = labels.get(key)
            if isinstance(value, str) and value.strip():
                service = value.strip()
                break
        if not service:
            service = query.strip()[:64] or "loki"
        level_hint = labels.get("detected_level") or labels.get("level")
        values = stream.get("values")
        if not isinstance(values, list):
            continue
        for item in values:
            if not isinstance(item, list) or len(item) < 2:
                continue
            stamp, message = item[0], item[1]
            try:
                nanoseconds = int(stamp)
            except TypeError, ValueError:
                continue
            at = datetime.fromtimestamp(nanoseconds / 1_000_000_000, UTC)
            text = str(message)
            lines.append(
                LogLine(
                    at=at,
                    level=detect_level(
                        text,
                        level_hint if isinstance(level_hint, str) else None,
                    ),
                    service=service,
                    message=text,
                    labels={str(key): str(value) for key, value in labels.items()},
                )
            )
    return lines


def parse_prometheus(payload: dict[str, Any], limit: int) -> list[Series]:
    """Normalize a Prometheus matrix response into ordered series."""
    data = payload.get("data")
    if not isinstance(data, dict):
        raise ToolException("Prometheus returned no data object.")
    result = data.get("result")
    if not isinstance(result, list):
        return []
    series: list[Series] = []
    names: Counter[str] = Counter()
    for item in result:
        if not isinstance(item, dict):
            continue
        metric = item.get("metric")
        metric = metric if isinstance(metric, dict) else {}
        name = _series_name(metric)
        names[name] += 1
        if names[name] > 1:
            name = f"{name} #{names[name]}"
        points: list[tuple[datetime, float]] = []
        raw_values = item.get("values")
        if not isinstance(raw_values, list):
            continue
        for pair in raw_values:
            if not isinstance(pair, list) or len(pair) < 2:
                continue
            try:
                at = datetime.fromtimestamp(float(pair[0]), UTC)
                value = float(pair[1])
            except TypeError, ValueError, OSError:
                continue
            if not math.isfinite(value):
                continue
            points.append((at, value))
        points.sort(key=lambda entry: entry[0])
        if points:
            series.append(Series(name=name, points=points[-MAX_POINTS:]))
        if len(series) >= limit:
            break
    return series


def _series_name(metric: dict[str, Any]) -> str:
    name = str(metric.get("__name__") or "metric")[:80]
    extras: list[str] = []
    for key in (
        "service_name",
        "service",
        "app",
        "job",
        "container",
        "instance",
    ):
        value = metric.get(key)
        if isinstance(value, str) and value.strip() and len(extras) < 2:
            extras.append(f'{key}="{value.strip()[:40]}"')
    return f"{name}{{{', '.join(extras)}}}" if extras else name


def _human_span(span: timedelta) -> str:
    seconds = int(span.total_seconds())
    if seconds % 86400 == 0:
        return f"{seconds // 86400}d"
    if seconds % 3600 == 0:
        return f"{seconds // 3600}h"
    if seconds % 60 == 0:
        return f"{seconds // 60}m"
    return f"{seconds}s"


def _number(value: float) -> str:
    if value == int(value):
        return f"{int(value)}"
    return f"{value:.3f}".rstrip("0").rstrip(".")


def _clip(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    return text[: limit - 20] + "\n… truncated for length."


def _time_param(value: datetime) -> str:
    """Whole Unix seconds, the form the Docker Engine API parses reliably."""
    return str(int(value.timestamp()))


def _parse_step(value: str) -> int:
    text = (value or "").strip().lower()
    units = {"s": 1, "m": 60, "h": 3600}
    match = re.fullmatch(r"(\d{1,4})([smh])", text)
    if not match:
        raise ToolException("Step must look like 15s, 1m or 1h.")
    seconds = int(match.group(1)) * units[match.group(2)]
    if seconds < 15:
        raise ToolException("Step must be at least 15s.")
    if seconds > 3600:
        raise ToolException("Step must be at most 1h.")
    return seconds


async def _get_json(
    url: str,
    params: dict[str, Any],
    headers: dict[str, str],
    name: str,
) -> dict[str, Any]:
    """One GET with a hard timeout, no redirects and a response size cap."""
    async with httpx.AsyncClient(
        timeout=HTTP_TIMEOUT,
        follow_redirects=False,
    ) as client:
        try:
            response = await client.get(url, params=params, headers=headers)
        except httpx.TimeoutException as exc:
            raise ToolException(
                f"{name} did not answer within {HTTP_TIMEOUT:.0f}s."
            ) from exc
        except httpx.HTTPError as exc:
            raise ToolException(f"Could not reach {name}: {exc}.") from exc

    if len(response.content) > MAX_RESPONSE_BYTES:
        raise ToolException(f"{name} returned more than 2 MB; narrow the query.")
    if response.status_code >= 400:
        detail = SPACE_RE.sub(" ", response.text).strip()[:200]
        raise ToolException(
            f"{name} returned HTTP {response.status_code}: {detail or 'no body'}"
        )
    try:
        payload = response.json()
    except ValueError as exc:
        raise ToolException(f"{name} returned a non-JSON response.") from exc
    if not isinstance(payload, dict):
        raise ToolException(f"{name} returned an unexpected payload.")
    if payload.get("status") == "error":
        raise ToolException(f"{name} rejected the query: {payload.get('error')}")
    return payload


def _require_loki(config: ObservabilityConfig) -> str:
    if not config.loki_url:
        raise ToolException(
            "Loki is not configured for this project. Add an observability block "
            "to .rig/permissions.json with a loki.url, or set RIG_LOKI_URL on the "
            "agent host, then retry. Local Docker logs may still work with "
            "source='docker' when infra.docker is on."
        )
    return config.loki_url


def _require_prometheus(config: ObservabilityConfig) -> str:
    if not config.prometheus_url:
        raise ToolException(
            "Prometheus is not configured for this project. Add an observability "
            "block to .rig/permissions.json with a prometheus.url, or set "
            "RIG_PROMETHEUS_URL on the agent host, then retry."
        )
    return config.prometheus_url


async def _docker_lines(
    container: str,
    start: datetime,
    end: datetime,
) -> list[LogLine]:
    binary = find_binary(DOCKER_LOGS_BINARY)
    if binary is None:
        raise ToolException(
            "The Docker log tool is not built on the agent host; run `make tools`."
        )
    if not DOCKER_REF_RE.match(container):
        raise ToolException(
            "The Docker container reference may contain letters, digits, dot, "
            "dash and underscore only."
        )
    argv = [
        str(binary),
        container,
        "--tail",
        "2000",
        "--timestamps",
        "--since",
        _time_param(start),
        "--until",
        _time_param(end),
    ]
    try:
        process = await asyncio.create_subprocess_exec(
            *argv,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError as exc:
        raise ToolException(f"Could not start the Docker log tool: {exc}.") from exc
    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(), timeout=DOCKER_TIMEOUT
        )
    except TimeoutError as exc:
        process.kill()
        await process.wait()
        raise ToolException("The Docker log tool timed out.") from exc
    if process.returncode != 0:
        detail = SPACE_RE.sub(" ", stderr.decode(errors="replace")).strip()[:300]
        raise ToolException(detail or "The Docker log tool failed.")
    return parse_docker_logs(stdout.decode(errors="replace"), container)


async def _loki_lines(
    config: ObservabilityConfig,
    query: str,
    start: datetime,
    end: datetime,
    fetch_limit: int,
) -> list[LogLine]:
    base = _require_loki(config)
    headers: dict[str, str] = {}
    if config.loki_token:
        headers["Authorization"] = f"Bearer {config.loki_token}"
    if config.loki_org_id:
        headers["X-Scope-OrgID"] = config.loki_org_id
    payload = await _get_json(
        f"{base}{LOKI_PATH}",
        {
            "query": query,
            "start": str(int(start.timestamp() * 1_000_000_000)),
            "end": str(int(end.timestamp() * 1_000_000_000)),
            "limit": str(fetch_limit),
            "direction": "backward",
        },
        headers,
        "Loki",
    )
    return parse_loki(payload, query)


def build_observability_tools(
    permissions: dict[str, Any] | None,
) -> tuple[list[BaseTool], list[str]]:
    """Bind the read-only observability tools for one run.

    The second value lists the sources that are usable right now, so the
    system prompt can tell the model where it may look.
    """
    config = observability_config(permissions)
    docker_ready = docker_logs_available(permissions)
    sources = list(config.sources)
    if docker_ready:
        sources.append("docker")

    async def observability_sources() -> str:
        """List the log and metric sources configured for this project."""
        lines = ["Observability sources for this project:"]
        lines.append(
            f"- Loki: {config.loki_url or 'not configured'}"
            + (" (token set)" if config.loki_token else "")
        )
        lines.append(
            f"- Prometheus: {config.prometheus_url or 'not configured'}"
            + (" (token set)" if config.prometheus_token else "")
        )
        lines.append(
            "- Docker logs: "
            + ("enabled (local daemon)" if docker_ready else "not enabled")
        )
        if not sources:
            lines.append(
                "Nothing is readable yet. Add an observability block to "
                ".rig/permissions.json or set RIG_LOKI_URL / RIG_PROMETHEUS_URL "
                "on the agent host. Docker logs need infra.enabled and "
                "infra.docker plus the rig-docker-logs binary."
            )
        else:
            lines.append(
                "Use observability_logs for log lines and observability_metrics "
                "for time series. Both accept a range such as 15m, 1h or 7d, or "
                "RFC3339 timestamps."
            )
        return "\n".join(lines)

    async def observability_logs(
        source: Literal["loki", "docker"] = "loki",
        query: str = "",
        since: str = "1h",
        until: str = "now",
        pattern: str | None = None,
        level: Literal["debug", "info", "warn", "error", "fatal"] | None = None,
        service: str | None = None,
        limit: int = 200,
    ) -> str:
        """Read logs from Loki or from one local Docker container."""
        try:
            start, end = resolve_range(since, until)
            regex = compile_pattern(pattern)
        except (TimeRangeError, ValueError) as exc:
            raise ToolException(str(exc)) from exc

        if source == "docker":
            if not docker_ready:
                raise ToolException(
                    "Docker logs need the project's infra.enabled and "
                    "infra.docker switches and a built rig-docker-logs binary."
                )
            if not query.strip():
                raise ToolException("Pass the Docker container name as query.")
            fetched = await _docker_lines(query.strip(), start, end)
        else:
            loki_query = query.strip()
            if not loki_query:
                raise ToolException(
                    'Pass a LogQL selector as query, for example {app="api"}.'
                )
            if "{" not in loki_query or "}" not in loki_query:
                raise ToolException("A LogQL query needs a stream selector in braces.")
            fetched = await _loki_lines(
                config,
                loki_query,
                start,
                end,
                min(5000, max(limit * 4, 200)),
            )

        selected = filter_and_limit(
            fetched,
            pattern=regex,
            level=level,
            service=service,
            limit=limit,
        )
        return summarize_logs(
            selected,
            fetched=len(fetched),
            source=source,
            start=start,
            end=end,
            query=query,
            pattern=pattern,
            level=level,
            service=service,
        )

    async def observability_metrics(
        query: str,
        since: str = "1h",
        until: str = "now",
        step: str = "1m",
        max_series: int = 6,
    ) -> str:
        """Read one PromQL range query from Prometheus."""
        try:
            start, end = resolve_range(since, until)
        except TimeRangeError as exc:
            raise ToolException(str(exc)) from exc
        step_seconds = _parse_step(step)
        total = int((end - start).total_seconds())
        points = math.ceil(total / step_seconds) + 1
        if points > MAX_POINTS:
            suggested = max(15, math.ceil(total / (MAX_POINTS - 1)))
            raise ToolException(
                f"{points} points exceed the {MAX_POINTS}-point limit; "
                f"use step={suggested}s or a shorter range."
            )
        promql = query.strip()
        if not promql:
            raise ToolException("Pass a PromQL query.")
        headers: dict[str, str] = {}
        if config.prometheus_token:
            headers["Authorization"] = f"Bearer {config.prometheus_token}"
        payload = await _get_json(
            f"{_require_prometheus(config)}{PROMETHEUS_PATH}",
            {
                "query": promql,
                "start": f"{start.timestamp():.3f}",
                "end": f"{end.timestamp():.3f}",
                "step": f"{step_seconds}s",
            },
            headers,
            "Prometheus",
        )
        series = parse_prometheus(payload, max(1, min(max_series, MAX_SERIES)))
        return summarize_metrics(
            series,
            source="prometheus",
            start=start,
            end=end,
            query=query,
            step=step,
        )

    sources_tool = StructuredTool.from_function(
        coroutine=observability_sources,
        name="observability_sources",
        description=(
            "List the observability sources this project can read: Loki, "
            "Prometheus, Docker logs. Call it before the first scan when you do "
            "not know what is configured, or when a query fails because the "
            "source is missing."
        ),
        args_schema=SourcesInput,
    )
    logs_tool = StructuredTool.from_function(
        coroutine=observability_logs,
        name="observability_logs",
        description=(
            "Read logs for a time range and answer from them. Sources: 'loki' "
            'with a LogQL stream selector (for example {app="checkout-api"}) or '
            "'docker' with one container name. since/until accept 15m, 1h, 24h, "
            "7d, 'now' or RFC3339 timestamps; ranges up to 7 days. pattern is a "
            "case-insensitive regular expression (a literal string when the "
            "regex is invalid); level is a minimum severity; service narrows by "
            "service name. The tool returns counts by level and service, the most "
            "repeated message patterns and exact lines. Quote only lines it "
            "returned; never invent log content."
        ),
        args_schema=LogsInput,
    )
    metrics_tool = StructuredTool.from_function(
        coroutine=observability_metrics,
        name="observability_metrics",
        description=(
            "Run one PromQL range query against Prometheus and answer from the "
            "series. since/until accept 15m, 1h, 24h, 7d or RFC3339 timestamps "
            "(maximum 7 days); step is 15s up to 1h and the result may not exceed "
            "240 points. The tool returns per-series last/min/max/mean plus the "
            "exact points as JSON, which you may pass to render_chart. Use it for "
            "CPU, memory, latency, error rate or request rate over time. Never "
            "invent a series or a missing point."
        ),
        args_schema=MetricsInput,
    )
    return [sources_tool, logs_tool, metrics_tool], sources


class SourcesInput(BaseModel):
    """The sources tool takes no arguments."""


LogText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
MomentText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]


class LogsInput(BaseModel):
    """Arguments of the log scan tool."""

    source: Literal["loki", "docker"] = Field(
        default="loki",
        description="'loki' for LogQL, 'docker' for one local container.",
    )
    query: str = Field(
        min_length=1,
        max_length=1000,
        description=("LogQL selector for Loki, or the container name for Docker."),
    )
    since: MomentText = Field(
        default="1h",
        description="Range start: 15m, 1h, 24h, 7d or an RFC3339 timestamp.",
    )
    until: MomentText = Field(
        default="now",
        description="Range end: 'now', a duration or an RFC3339 timestamp.",
    )
    pattern: LogText | None = Field(
        default=None,
        description="Optional case-insensitive regex or literal substring.",
    )
    level: Literal["debug", "info", "warn", "error", "fatal"] | None = Field(
        default=None,
        description="Return this severity and above.",
    )
    service: str | None = Field(
        default=None,
        max_length=64,
        description="Optional service name filter (case-insensitive).",
    )
    limit: int = Field(
        default=200,
        ge=1,
        le=MAX_LOGS,
        description="Maximum log lines to return, newest first.",
    )


class MetricsInput(BaseModel):
    """Arguments of the metric scan tool."""

    query: str = Field(
        min_length=1,
        max_length=1000,
        description="PromQL expression, for example rate(http_requests_total[5m]).",
    )
    since: MomentText = Field(
        default="1h",
        description="Range start: 15m, 1h, 24h, 7d or an RFC3339 timestamp.",
    )
    until: MomentText = Field(
        default="now",
        description="Range end: 'now', a duration or an RFC3339 timestamp.",
    )
    step: str = Field(
        default="1m",
        max_length=10,
        description="Resolution from 15s to 1h; the result stays under 240 points.",
    )
    max_series: int = Field(
        default=6,
        ge=1,
        le=MAX_SERIES,
        description="How many series to return.",
    )


def _to_ms(value: Any, label: str) -> int:
    """Accept ISO timestamps, Unix seconds or Unix milliseconds."""
    if isinstance(value, bool):
        raise ToolException(f"{label} is not a timestamp.")
    if isinstance(value, (int, float)):
        number = float(value)
        if not math.isfinite(number) or number < 0:
            raise ToolException(f"{label} is not a finite timestamp.")
        return int(number * 1000) if abs(number) < 100_000_000_000 else int(number)
    text = str(value or "").strip()
    if not text:
        raise ToolException(f"{label} is empty; pass ISO 8601 or Unix seconds.")
    try:
        parsed = datetime.fromisoformat(text.replace("z", "+00:00"))
    except ValueError as exc:
        raise ToolException(
            f"{label} must be ISO 8601, Unix seconds or Unix milliseconds."
        ) from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return int(parsed.timestamp() * 1000)


def _labels(values: dict[str, str] | None) -> dict[str, str]:
    labels = values or {}
    if len(labels) > 8:
        raise ToolException("A log line may carry at most 8 labels.")
    cleaned: dict[str, str] = {}
    for key, value in labels.items():
        name = str(key).strip()
        text = str(value).strip()
        if not name or len(name) > 40 or len(text) > 200:
            raise ToolException(
                "A label needs a short key and a value under 200 characters."
            )
        cleaned[name] = text
    return cleaned


class PointInput(BaseModel):
    """One metric point; `t` is ISO, Unix seconds or Unix milliseconds."""

    t: str | float | int = Field(description="Timestamp: ISO 8601, Unix seconds or ms.")
    v: float = Field(allow_inf_nan=False, description="Numeric value.")


class SeriesInput(BaseModel):
    """One named series with ordered points."""

    name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    points: list[PointInput] = Field(min_length=1, max_length=MAX_POINTS)


class PanelInput(BaseModel):
    """One metric panel."""

    id: Annotated[
        str,
        StringConstraints(strip_whitespace=True, pattern=r"^[a-z0-9][a-z0-9_-]{0,39}$"),
    ]
    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    unit: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
    ]
    kind: Literal["line", "area", "bar"] = "line"
    series: list[SeriesInput] = Field(min_length=1, max_length=MAX_SERIES)
    headline: str | None = Field(default=None, max_length=40)
    query: str | None = Field(default=None, max_length=1000)
    description: str | None = Field(default=None, max_length=500)
    status: Literal["ok", "warn", "error"] | None = None


class DashboardLogInput(BaseModel):
    """One exact log line from a source."""

    timestamp: str | float | int = Field(
        description="Timestamp: ISO 8601, Unix seconds or ms."
    )
    level: Literal["debug", "info", "warn", "error", "fatal"] = "info"
    service: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)
    ]
    message: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)
    ]
    labels: dict[str, str] | None = None


class DashboardAlertInput(BaseModel):
    """One alert the source returned."""

    level: Literal["info", "warn", "critical"] = "info"
    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    detail: str | None = Field(default=None, max_length=500)
    at: str | float | int = Field(
        description="Timestamp: ISO 8601, Unix seconds or ms."
    )


class RenderObservabilityInput(BaseModel):
    """Arguments of the dashboard tool."""

    id: str | None = Field(
        default=None,
        max_length=40,
        description=(
            "Stable dashboard id; pass the saved id to replace that dashboard "
            "instead of adding a duplicate. Omit for a new one."
        ),
    )
    title: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
    ]
    source: Literal["docker", "ssh", "file", "loki", "prometheus", "mixed"] = "mixed"
    range_from: str | float | int = Field(
        description="Range start: ISO 8601, Unix seconds or ms."
    )
    range_to: str | float | int = Field(
        description="Range end: ISO 8601, Unix seconds or ms."
    )
    panels: list[PanelInput] = Field(min_length=1, max_length=8)
    logs: list[DashboardLogInput] = Field(default_factory=list, max_length=500)
    alerts: list[DashboardAlertInput] | None = Field(default=None, max_length=20)
    description: str | None = Field(default=None, max_length=500)


class ReadObservabilityInput(BaseModel):
    """Arguments of the dashboard read tool."""

    title: str | None = Field(
        default=None,
        max_length=120,
        description="Optional case-insensitive part of a title to narrow the list.",
    )
    limit: int = Field(
        default=3,
        ge=1,
        le=8,
        description="How many saved dashboards to return, newest first.",
    )


class ObservabilityLibrary:
    """Dashboards saved for the project, newest first, plus this run's output."""

    def __init__(self, existing: list[dict[str, Any]] | None = None) -> None:
        items = [item for item in (existing or []) if isinstance(item, dict)]
        items.sort(key=lambda item: float(item.get("generatedAt") or 0), reverse=True)
        self._items = items

    def add(self, spec: dict[str, Any]) -> None:
        self._items = [item for item in self._items if item.get("id") != spec.get("id")]
        self._items.insert(0, spec)

    def find(self, title: str | None, limit: int) -> list[dict[str, Any]]:
        needle = (title or "").strip().lower()
        matches = [
            item
            for item in self._items
            if not needle or needle in str(item.get("title", "")).lower()
        ]
        return matches[:limit]

    def __len__(self) -> int:
        return len(self._items)


def dashboard_spec(payload: RenderObservabilityInput) -> dict[str, Any]:
    """The wire shape shared with the desktop and the API."""
    start = _to_ms(payload.range_from, "range_from")
    end = _to_ms(payload.range_to, "range_to")
    if start >= end:
        raise ToolException("range_from must be earlier than range_to.")
    dashboard_id = (payload.id or "").strip() or f"obs-{uuid.uuid4().hex[:8]}"
    spec: dict[str, Any] = {
        "id": dashboard_id,
        "title": payload.title,
        "generatedAt": int(datetime.now(UTC).timestamp() * 1000),
        "range": {"from": start, "to": end},
        "source": payload.source,
        "panels": [
            {
                "id": panel.id,
                "title": panel.title,
                "unit": panel.unit,
                "kind": panel.kind,
                "series": [
                    {
                        "name": series.name,
                        "points": [
                            {"t": _to_ms(point.t, "point.t"), "v": point.v}
                            for point in sorted(
                                series.points,
                                key=lambda item: _to_ms(item.t, "point.t"),
                            )
                        ],
                    }
                    for series in panel.series
                ],
                **({"headline": panel.headline} if panel.headline else {}),
                **({"query": panel.query} if panel.query else {}),
                **({"description": panel.description} if panel.description else {}),
                **({"status": panel.status} if panel.status else {}),
            }
            for panel in payload.panels
        ],
        "logs": sorted(
            [
                {
                    "timestamp": _to_ms(log.timestamp, "log.timestamp"),
                    "level": log.level,
                    "service": log.service,
                    "message": log.message,
                    **({"labels": _labels(log.labels)} if log.labels else {}),
                }
                for log in payload.logs
            ],
            key=lambda item: item["timestamp"],
            reverse=True,
        )[:MAX_LOGS],
    }
    if payload.description:
        spec["description"] = payload.description
    if payload.alerts:
        spec["alerts"] = [
            {
                "level": alert.level,
                "title": alert.title,
                **({"detail": alert.detail} if alert.detail else {}),
                "at": _to_ms(alert.at, "alert.at"),
            }
            for alert in payload.alerts
        ]
    return spec


def dashboard_summary(spec: dict[str, Any]) -> str:
    """One line the model can read back after the call."""
    panels = len(spec.get("panels") or [])
    logs = len(spec.get("logs") or [])
    return (
        f'Saved observability dashboard "{spec.get("title")}" '
        f"({spec.get('source')}, {panels} panels, {logs} log lines). "
        "It appears in the reply and on the project Observability page. "
        "Use the same id to update it instead of creating a duplicate."
    )


def build_observability_dashboard_tools(
    emit: Callable[[dict[str, Any]], None] | None = None,
    existing: list[dict[str, Any]] | None = None,
) -> list[BaseTool]:
    """Bind the dashboard writer and reader to one run."""
    library = ObservabilityLibrary(existing)

    async def render_observability(
        title: str,
        range_from: str | float,
        range_to: str | float,
        panels: list[PanelInput],
        source: Literal["docker", "ssh", "file", "loki", "prometheus", "mixed"] = (
            "mixed"
        ),
        logs: list[DashboardLogInput] | None = None,
        alerts: list[DashboardAlertInput] | None = None,
        id: str | None = None,
        description: str | None = None,
    ) -> str:
        payload = RenderObservabilityInput(
            id=id,
            title=title,
            source=source,
            range_from=range_from,
            range_to=range_to,
            panels=panels,
            logs=logs or [],
            alerts=alerts,
            description=description,
        )
        spec = dashboard_spec(payload)
        library.add(spec)
        if emit is not None:
            emit({"type": "observability", "observability": spec})
        return dashboard_summary(spec)

    async def read_observability(title: str | None = None, limit: int = 3) -> str:
        payload = ReadObservabilityInput(title=title, limit=limit)
        found = library.find(payload.title, payload.limit)
        return json.dumps(
            {
                "count": len(found),
                "saved": len(library),
                "dashboards": found,
                "note": (
                    "No saved observability dashboards match this project yet."
                    if not found
                    else "Pass a dashboard id to render_observability to update it."
                ),
            },
            ensure_ascii=False,
        )

    render_tool = StructuredTool.from_function(
        coroutine=render_observability,
        name="render_observability",
        description=(
            "Save a Grafana-like observability snapshot to the project "
            "Observability page and show a summary in the reply. Use it after "
            "observability_logs or observability_metrics when the answer is "
            "about health, errors or load over time. Supply up to 8 panels "
            "(line/area/bar, up to 6 series and 240 points each) and up to 500 "
            "exact log lines; every value must come from tool output, never "
            "invented. Timestamps may be ISO 8601 or Unix seconds. Pass an "
            "existing id to replace that dashboard in place."
        ),
        args_schema=RenderObservabilityInput,
    )
    read_tool = StructuredTool.from_function(
        coroutine=read_observability,
        name="read_observability",
        description=(
            "Read the observability dashboards already saved for this project "
            "as JSON, newest first. Use it when the user refers to an earlier "
            "dashboard or before drawing one that may already exist."
        ),
        args_schema=ReadObservabilityInput,
    )
    return [render_tool, read_tool]
