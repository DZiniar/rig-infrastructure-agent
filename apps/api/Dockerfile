FROM node:22-bookworm-slim AS runner

WORKDIR /repo
RUN corepack enable

# better-sqlite3 has no prebuilt binary for this Node ABI, so it compiles here.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# Workspace manifests first, so dependency installs cache independently of src.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/web/package.json ./apps/web/
COPY apps/backoffice/package.json ./apps/backoffice/
COPY apps/api/package.json ./apps/api/
COPY apps/desktop/package.json ./apps/desktop/
COPY packages/shared/package.json ./packages/shared/

# `tsx` is a dev dependency, so install everything for the API only.
RUN pnpm install --frozen-lockfile --filter @rig/api...

COPY apps/api ./apps/api
COPY packages/shared ./packages/shared

WORKDIR /repo/apps/api
ENV NODE_ENV=production
ENV PORT=8787
ENV AUTH_DB_PATH=/data/auth.db

EXPOSE 8787
CMD ["pnpm", "start"]
