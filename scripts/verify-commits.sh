#!/usr/bin/env bash
# Verify that every commit in a range carries a signature.
#
# Usage:
#   ./scripts/verify-commits.sh            # whole history
#   ./scripts/verify-commits.sh origin/main..HEAD
#   ALLOW_UNSIGNED=1 ./scripts/verify-commits.sh   # report only
#
# Exits non-zero when a commit is not signed and ALLOW_UNSIGNED is not set.

set -euo pipefail

RANGE="${1:-HEAD}"

status=0
unsigned=0
checked=0

while IFS=$'\t' read -r sha signature; do
  [ -n "$sha" ] || continue
  checked=$((checked + 1))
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
done < <(git log --format='%H%x09%G?' "$RANGE")

echo "checked $checked commit(s), $unsigned unsigned" >&2
exit "$status"
