# --- build -----------------------------------------------------------------
FROM node:22-bookworm-slim AS build

WORKDIR /repo
RUN corepack enable

COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY apps/web/package.json ./apps/web/
COPY apps/backoffice/package.json ./apps/backoffice/
COPY apps/api/package.json ./apps/api/
COPY apps/desktop/package.json ./apps/desktop/
COPY packages/shared/package.json ./packages/shared/

RUN pnpm install --frozen-lockfile --filter @rig/backoffice...

COPY apps/backoffice ./apps/backoffice

# The API serves the same build under `/admin`. The standalone Docker service
# owns its host root, so the image builds with a `/` base.
ARG VITE_BASE=/
ENV VITE_BASE=$VITE_BASE
RUN pnpm --filter @rig/backoffice build

# --- serve -----------------------------------------------------------------
FROM nginx:1.27-alpine AS runner
COPY apps/backoffice/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/backoffice/dist /usr/share/nginx/html
EXPOSE 80
