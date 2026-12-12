# The tools the agent calls are Go binaries. Build them in a separate stage so
# the runtime image carries no Go toolchain.
FROM golang:1.25-bookworm AS tools
WORKDIR /src
COPY tools ./tools
RUN cd tools && for pair in \
    fs-list:rig-list-directory fs-read:rig-read-file \
    fs-search:rig-search-workspace fs-write:rig-write-file \
    exec-run:rig-run-command \
    ssh-list:rig-ssh-list-directory ssh-read:rig-ssh-read-file \
    ssh-search:rig-ssh-search-workspace ssh-write:rig-ssh-write-file \
    ssh-run:rig-ssh-run-command ssh-check:rig-ssh-check \
    infra-overview:rig-infra-overview infra-resources:rig-infra-resources \
    infra-network:rig-infra-network infra-ports:rig-infra-ports \
    infra-processes:rig-infra-processes infra-services:rig-infra-services \
    docker-overview:rig-docker-overview docker-containers:rig-docker-containers \
    docker-inspect:rig-docker-inspect docker-logs:rig-docker-logs \
    docker-stats:rig-docker-stats docker-images:rig-docker-images \
    docker-networks:rig-docker-networks docker-volumes:rig-docker-volumes; \
    do CGO_ENABLED=0 go build -trimpath -o "/out/${pair#*:}" "./${pair%%:*}"; done

# uv ships a Python 3.14 interpreter, which `pyproject.toml` requires.
FROM ghcr.io/astral-sh/uv:python3.14-bookworm-slim AS runner

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1
ENV UV_LINK_MODE=copy
ENV PYTHONUNBUFFERED=1

# Docker tools proxy the remote Engine API through `ssh HOST docker system
# dial-stdio`, so the runtime image needs a client for a project with an SSH
# target. The Go SSH tools keep their own implementation.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssh-client \
    && rm -rf /var/lib/apt/lists/*

COPY apps/agent/pyproject.toml apps/agent/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY apps/agent/rig_agent ./rig_agent
COPY --from=tools /out/ /app/bin/
RUN chmod 755 /app/bin/rig-*
RUN uv sync --frozen --no-dev

EXPOSE 8788
CMD ["uv", "run", "--no-dev", "uvicorn", "rig_agent.app:app", "--host", "0.0.0.0", "--port", "8788"]
