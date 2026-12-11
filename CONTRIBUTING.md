# Contributing to Rig

## Commits

- Conventional Commits: `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`,
  `style:`, `test:`. Scope when useful: `feat(desktop):`, `fix(web):`.
- One commit = one meaningful unit. No "wip", no mixed refactors.
- Short imperative subject, no trailing period. Body when the reason is not
  obvious.
- Keep the tree green: `pnpm typecheck`, `pnpm build` and `pnpm test` before
  committing. `make test-go` and `make test-agent` cover the other runtimes.
- Do not rewrite published history; `main` is protected against force-push.

## Pull requests

- Work on a branch, push it and open a pull request. Never push to `main`.
- CI must be green. `.github/workflows/auto-merge.yml` watches the `CI`
  workflow and enables squash auto-merge when it succeeds for the pull
  request's current head commit; GitHub then performs the merge and deletes
  the branch. Do not merge by hand.
- Do not push to a pull request while its CI run is in flight: a newer head
  makes the finished run stale, and the rule waits for the next run instead of
  merging untested code.

## Signed commits

Every commit must be signed, so authorship can be verified. `main` has a
ruleset that rejects unsigned commits. Commit as the repository owner,
`D. Ziniar <138187815+DZiniar@users.noreply.github.com>`, with the owner's SSH
signing key; never commit under another identity.

```sh
git config gpg.format ssh
git config user.signingkey ~/.ssh/id_ed25519.pub
git config commit.gpgsign true

# let git verify SSH signatures locally
printf '%s %s\n' "$(git config user.email)" "$(cat ~/.ssh/id_ed25519.pub)" \
  > .git/allowed_signers
git config gpg.ssh.allowedSignersFile "$PWD/.git/allowed_signers"

git log --show-signature -1
```

Register the same public key in GitHub → Settings → SSH and GPG keys → **New
SSH key** → *Signing key*. Check a range before pushing:

```sh
./scripts/verify-commits.sh            # whole history
./scripts/verify-commits.sh origin/main..HEAD
```

## Tests

- Node: `pnpm test` (vitest). Covers permission file parsing, NDJSON events,
  the mock agent, project onboarding and permissions on disk, the API health
  routes and project store, the web fetch wrapper, desktop formatting and the
  pricing page.
- Python: `make test-agent` (unittest) for the agent helpers and HTTP surface.
- Go: `make test-go`.
- CI: `.github/workflows/ci.yml` runs all of the above plus the production
  build on pushes and pull requests.
- Add a test with the change that introduces behaviour worth protecting.

## What never goes into git

- Secrets and keys: `.env`, `.env.*` (except `.env.example`), tokens, private
  SSH/GPG keys, generated demo secrets.
- `node_modules`, `dist`, `out`, `release`, `build`, caches, `*.tsbuildinfo`.
- Desktop packages and other binaries (`*.dmg`, `*.AppImage`, `*.exe`, `*.deb`,
  `*.rpm`, `*.asar`).
- Logs, SQLite databases, local data, editor and OS files.

The `.gitignore` covers these. If you add a new build artefact or binary format,
extend `.gitignore` in the same commit.

## Layout

```
apps/api/          Hono + Better Auth + SQLite, agent proxy
apps/agent/        FastAPI + LangGraph runtime
apps/web/          landing and user portal
apps/backoffice/   admin console
apps/desktop/      Electron harness
packages/shared/   types, event protocol, permissions parser, mock agent
tools/             one Go tool per directory (rig-list-directory, rig-ssh-*, ...)
examples/          checkout-lab mock target
scripts/           dev runner and checks
```

Shared behaviour goes into `packages/shared`. The renderer never talks to the OS
directly, only through the typed preload bridge. Clients never call the agent
directly: add proxied endpoints under `/api/agent/*`.
