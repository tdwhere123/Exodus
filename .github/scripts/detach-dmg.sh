#!/usr/bin/env bash
# Require a successful normal detach. Retry only a transient busy volume;
# the caller retains its failure-path cleanup trap.
set -euo pipefail
if [[ $# -ne 1 || -z "${1:-}" ]]; then
  echo "usage: detach-dmg.sh MOUNT" >&2
  exit 2
fi
mount="$1"
for attempt in 1 2 3; do
  if output=$(LC_ALL=C hdiutil detach "$mount" 2>&1); then
    printf '%s\n' "$output"
    exit 0
  else
    status=$?
  fi
  printf '%s\n' "$output" >&2
  if [[ "$output" != *"Resource busy"* || "$attempt" == 3 || "$status" -ge 128 ]]; then
    exit "$status"
  fi
  printf 'Transient DMG detach resource busy, retry %s/2\n' "$attempt" >&2
  sleep 2
done
