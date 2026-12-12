"""Settings for the agent service.

The project keeps one `.env` at the `demo2/` root, shared with the Node API, so
the service reads it from there. A service-local `apps/agent/.env` is loaded
second and wins, which makes standalone runs easy without touching the root
file.
"""

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

SERVICE_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = SERVICE_DIR.parent.parent

load_dotenv(PROJECT_DIR / ".env")
load_dotenv(SERVICE_DIR / ".env", override=True)


@dataclass(frozen=True)
class Settings:
    """OpenCode Go speaks the OpenAI Chat Completions protocol."""

    base_url: str
    api_key: str | None
    model: str
    # Models the chat may switch between; `model` is always one of them.
    models: tuple[str, ...]
    # Context limit of the model, shown by the desktop as a usage meter.
    context_window: int
    org_id: str | None
    request_timeout: float
    approval_timeout: float
    recursion_limit: int
    service_token: str | None


def _float_env(name: str, default: float) -> float:
    raw = os.getenv(name)
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


def _int_env(name: str, default: int) -> int:
    raw = os.getenv(name)
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _models_env(name: str, default: str) -> tuple[str, ...]:
    """A comma-separated allowlist; the default model always comes first."""
    raw = os.getenv(name, "")
    models = [item.strip() for item in raw.split(",") if item.strip()]
    if default not in models:
        models.insert(0, default)
    return tuple(dict.fromkeys(models))


def resolve_model(settings: Settings, requested: str | None) -> str:
    """The requested model when it is allowed, otherwise the deployment default."""
    models = getattr(settings, "models", (settings.model,))
    if requested and requested in models:
        return requested
    return settings.model


_default_model = os.getenv("AGENT_MODEL", "hy4-flash")

settings = Settings(
    base_url=os.getenv(
        "OPENCODE_BASE_URL", "https://opencode.ai/inference/go/openai/v1"
    ).rstrip("/"),
    # A personal API key or a service account key from the OpenCode Console.
    api_key=os.getenv("OPENCODE_API_KEY") or None,
    model=_default_model,
    # Optional alternatives for the chat model picker. An empty value keeps the
    # single default model, so a deployment without a list behaves as before.
    models=_models_env("AGENT_MODELS", _default_model),
    # Tokens a single request may carry. Only drives the desktop's context
    # meter; the model still enforces its own limit.
    context_window=_int_env("AGENT_CONTEXT_WINDOW", 128_000),
    org_id=os.getenv("OPENCODE_ORG_ID") or None,
    request_timeout=_float_env("AGENT_REQUEST_TIMEOUT", 120.0),
    approval_timeout=_float_env("RIG_APPROVAL_TIMEOUT", 120.0),
    # LangGraph counts every model and tool node as one step, so a task that
    # needs many tool calls plus approval round-trips exceeds a small limit.
    # A real investigation (read files, then a dozen remote checks) runs past
    # 60 steps easily: the old default of 64 failed mid-answer. 256 leaves room
    # for roughly 125 tool calls per run.
    recursion_limit=_int_env("AGENT_RECURSION_LIMIT", 256),
    # Shared secret between the Node API and this service. Without it the
    # service accepts loopback callers only; set it whenever the two run on
    # different hosts.
    service_token=os.getenv("AGENT_SERVICE_TOKEN") or None,
)
