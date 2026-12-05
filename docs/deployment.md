# Deploying Rig

Production runs the four Docker services from [docker-compose.yml](../docker-compose.yml) on one host behind a reverse proxy. `main` is deployed automatically after CI passes.

Live: <https://rig.dziniar.dev> · Admin: <https://admin.rig.dziniar.dev>

## Pipeline

1. Push to `main` runs [CI](../.github/workflows/ci.yml).
2. When CI succeeds, [Deploy](../.github/workflows/deploy.yml) opens an SSH session to the host.
3. The host fetches and resets its checkout to the exact commit CI passed.
4. [scripts/deploy.sh](../scripts/deploy.sh) builds the images, starts the services, waits for health and checks the API-to-agent connection.

`Deploy` can also be dispatched by hand from the Actions tab.

## GitHub configuration

Repository secrets:

| Secret | Value |
| --- | --- |
| `VPS_HOST` | Server address |
| `VPS_USER` | SSH user that owns the checkout and can run Docker |
| `VPS_SSH_KEY` | Private half of the deploy key |
| `VPS_KNOWN_HOSTS` | `ssh-keyscan -t ed25519` output for the host |
| `VPS_PATH` | Absolute path of the checkout, e.g. `/home/admin/rig` |

Use a dedicated key for deployment, not a personal one. Add its public half to `~/.ssh/authorized_keys` on the server.

The workflow uses the `production` environment, which is where deployment approvals or protection rules belong.

## Host layout

```sh
git clone https://github.com/DZiniar/rig-infrastructure-agent.git ~/rig
cd ~/rig
cp .env.example .env    # then fill in the production values
```

`.env` is untracked and survives `git reset --hard`. It must set at least:

```sh
BETTER_AUTH_SECRET=<openssl rand -base64 48>
BETTER_AUTH_URL=https://rig.dziniar.dev
APP_ORIGINS=https://rig.dziniar.dev,https://admin.rig.dziniar.dev
ADMIN_URL=https://admin.rig.dziniar.dev
AUTH_DB_PATH=/data/auth.db
AGENT_SERVICE_TOKEN=<random token>
OPENCODE_API_KEY=<key>
DEMO_ACCESS=false
ADMIN_EMAILS=<admin email>
```

Do not enable `DEMO_ACCESS` in production: it gives every visitor the same account.

Keep container ports on loopback with a host-specific `docker-compose.override.yml`, and let the reverse proxy terminate TLS. The reference host uses Caddy on `127.0.0.1` ports `18080` (web), `18081` (admin) and `18082` (API); the agent is not published.

## Manual deploy and rollback

```sh
cd ~/rig
git fetch origin
git reset --hard <sha>
bash scripts/deploy.sh
```

Rollback is the same command with the previous SHA. The SQLite volume (`rig_rig-data`) is not touched by a deploy or rollback.

## Checks

```sh
docker compose ps
curl -fsS https://rig.dziniar.dev/api/health
curl -fsS https://admin.rig.dziniar.dev/healthz
```

The deploy script fails when any service is not healthy or when the API cannot reach the agent.
