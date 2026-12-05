# uv ships a Python 3.14 interpreter, which `pyproject.toml` requires.
FROM ghcr.io/astral-sh/uv:python3.14-bookworm-slim AS runner

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy
ENV PYTHONUNBUFFERED=1

COPY apps/agent/pyproject.toml apps/agent/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY apps/agent/rig_agent ./rig_agent
RUN uv sync --frozen --no-dev

EXPOSE 8788
CMD ["uv", "run", "--no-dev", "uvicorn", "rig_agent.app:app", "--host", "0.0.0.0", "--port", "8788"]
