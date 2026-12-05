# Contributing to Rig

## Commit identity

Every commit in this repository is authored and signed by one identity:

```
D. Ziniar (DZiniar) <138187815+DZiniar@users.noreply.github.com>
```

Commits from any other name or email are rejected. This applies to history as
well: do not merge someone else's commits, do not rewrite authors, and do not
push with a different `user.name` / `user.email`.

Set it locally, once per clone:

```sh
git config user.name 'D. Ziniar'
git config user.email '138187815+DZiniar@users.noreply.github.com'
```

### Signing

Commits must carry a signature that GitHub can verify, made with the same
account that authors the commit. Configure SSH signing with the key already
registered on GitHub (or a dedicated signing key):

```sh
git config gpg.format ssh
git config user.signingkey ~/.ssh/id_ed25519.pub
git config commit.gpgsign true

# let git verify SSH signatures against this key
printf '138187815+DZiniar@users.noreply.github.com %s\n' \
  "$(cat ~/.ssh/id_ed25519.pub)" > .git/allowed_signers
git config gpg.ssh.allowedSignersFile "$PWD/.git/allowed_signers"

# verify locally
git log --show-signature -1
```

Register the signing key in GitHub → Settings → SSH and GPG keys → **New SSH
key** → *Signing key*. A commit signed by another account, or an unsigned
commit, is rejected.

Check the current history before pushing:

```sh
./scripts/verify-commits.sh
```

The script fails when a commit has the wrong author or no signature.

## Commits

- Conventional Commits: `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`,
  `style:`, `test:`. Scope when useful: `feat(desktop):`, `fix(web):`.
- One commit = one meaningful unit. No "wip", no mixed refactors.
- Short imperative subject, no trailing period. Body when the reason is not
  obvious.
- Keep the tree green: `pnpm typecheck` and `pnpm build` before committing.
- Do not rewrite published history without agreement; `git push --force` on
  `main` is not allowed.

## What never goes into git

- Secrets and keys: `.env`, `.env.*` (except `.env.example`), tokens, private
  SSH/GPG keys.
- `node_modules`, `dist`, `out`, `release`, `build`, caches, `*.tsbuildinfo`.
- Desktop packages and other binaries (`*.dmg`, `*.AppImage`, `*.exe`, `*.deb`,
  `*.rpm`, `*.asar`).
- Logs, SQLite databases, local data, editor and OS files.

The `.gitignore` already covers these. If you add a new build artefact or a new
binary format, extend `.gitignore` in the same commit.

## Layout

```
apps/web/          landing and user portal
apps/backoffice/   admin console
apps/desktop/      Electron harness
packages/shared/   types, event protocol, helpers
tools/             Go read-only workspace tools (rig-fs)
scripts/           dev runner and checks
```

Shared behaviour goes into `packages/shared`; the renderer never talks to the OS
directly, only through the typed preload bridge. The API and agent services are
out of scope for this repository.
