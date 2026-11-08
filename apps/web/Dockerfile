# --- build -----------------------------------------------------------------
FROM node:22-bookworm-slim AS build

WORKDIR /repo
RUN corepack enable

# Workspace manifests first, so dependency installs cache independently of src.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/web/package.json ./apps/web/
COPY apps/backoffice/package.json ./apps/backoffice/
COPY apps/api/package.json ./apps/api/
COPY apps/desktop/package.json ./apps/desktop/
COPY packages/shared/package.json ./packages/shared/

# Only the user portal and its dependencies: no Electron download.
RUN pnpm install --frozen-lockfile --filter @rig/web...

COPY apps/web ./apps/web

# --- serve -----------------------------------------------------------------
RUN pnpm --filter @rig/web build

FROM nginx:1.27-alpine AS runner
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 80
