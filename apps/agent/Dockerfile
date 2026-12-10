# The read-only workspace tools the agent calls are a Go binary. Build it in a
# separate stage so the runtime image carries no Go toolchain.
FROM golang:1.25-bookworm AS tools
WORKDIR /src
COPY tools ./tools
RUN cd tools && CGO_ENABLED=0 go build -trimpath -o /out/rig-fs ./fs \
    && CGO_ENABLED=0 go build -trimpath -o /out/rig-exec ./exec \
    && CGO_ENABLED=0 go build -trimpath -o /out/rig-ssh ./ssh \
    && CGO_ENABLED=0 go build -trimpath -o /out/rig-infra ./infra \
    && CGO_ENABLED=0 go build -trimpath -o /out/rig-docker ./docker

# uv ships a Python 3.14 interpreter, which `pyproject.toml` requires.
FROM ghcr.io/astral-sh/uv:python3.14-bookworm-slim AS runner

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy
ENV PYTHONUNBUFFERED=1

COPY apps/agent/pyproject.toml apps/agent/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY apps/agent/rig_agent ./rig_agent
COPY --from=tools /out/rig-fs /app/bin/rig-fs
COPY --from=tools /out/rig-exec /app/bin/rig-exec
COPY --from=tools /out/rig-ssh /app/bin/rig-ssh
COPY --from=tools /out/rig-infra /app/bin/rig-infra
COPY --from=tools /out/rig-docker /app/bin/rig-docker
RUN chmod 755 /app/bin/rig-fs /app/bin/rig-exec /app/bin/rig-ssh /app/bin/rig-infra /app/bin/rig-docker
RUN uv sync --frozen --no-dev

EXPOSE 8788
CMD ["uv", "run", "--no-dev", "uvicorn", "rig_agent.app:app", "--host", "0.0.0.0", "--port", "8788"]
