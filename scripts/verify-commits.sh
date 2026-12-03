#!/usr/bin/env bash
# Verify that every commit is authored (and optionally signed) by D. Ziniar.
#
# Usage:
#   ./scripts/verify-commits.sh            # whole history
#   ./scripts/verify-commits.sh origin/main..HEAD
#   ALLOW_UNSIGNED=1 ./scripts/verify-commits.sh   # authors only
#
# Exits non-zero when a commit has a wrong author, or is not signed and
# ALLOW_UNSIGNED is not set.

set -euo pipefail

EXPECTED_NAME="D. Ziniar"
EXPECTED_EMAIL="138187815+DZiniar@users.noreply.github.com"
RANGE="${1:-HEAD}"

status=0
unsigned=0
checked=0

while IFS=$'\t' read -r sha author_name author_email signature; do
  [ -n "$sha" ] || continue
  checked=$((checked + 1))
  if [ "$author_name" != "$EXPECTED_NAME" ] || [ "$author_email" != "$EXPECTED_EMAIL" ]; then
    echo "wrong author: ${sha:0:12} ${author_name} <${author_email}>" >&2
    status=1
  fi
  case "$signature" in
    G|U) ;; # good signature (or good, untrusted)
    *)
      unsigned=$((unsigned + 1))
      if [ -z "${ALLOW_UNSIGNED:-}" ]; then
        echo "unsigned commit: ${sha:0:12} $(git log -1 --format=%s "$sha")" >&2
        status=1
      fi
      ;;
  esac
done < <(git log --format='%H%x09%an%x09%ae%x09%G?' "$RANGE")

echo "checked $checked commit(s), $unsigned unsigned" >&2
exit "$status"
