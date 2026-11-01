#!/usr/bin/env bash
set -euo pipefail
export PATH="${HOME}/.local/node-current/bin:${PATH}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
if [[ -z "${EV_ROOT:-}" ]]; then
  echo "EV_ROOT is required (evidence root)" >&2
  exit 2
fi
mkdir -p "$EV_ROOT/raw"
echo "EV_ROOT=$EV_ROOT"
echo "HEAD=$(git rev-parse HEAD)"
echo "node=$(node -v)"

SCRIPTS=(
  atomic-commit.mjs
  crash-before-commit.mjs
  crash-after-biz-before-pi.mjs
  dup-deliver.mjs
  missing-target-session.mjs
  map-conflict.mjs
  submit-error-pause.mjs
  after-submit-before-mark.mjs
  no-pi-private-table.mjs
  storage-contrast.mjs
)

fail=0
for s in "${SCRIPTS[@]}"; do
  echo "=== RUN $s ==="
  if node "tests/biz/$s"; then
    echo "=== PASS $s ==="
  else
    echo "=== FAIL $s ===" >&2
    fail=1
  fi
done
exit "$fail"
