#!/usr/bin/env bash
set -euo pipefail
export PATH="${HOME}/.local/node-current/bin:${PATH}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
EV_ROOT="${EV_ROOT:-/workspace/projects/exodus-eng/evidence/g0/ex-002-upstream-probes}"
cd "$ROOT"
NODE_BIN="$(command -v node)"
echo "node=$NODE_BIN"
echo "version=$($NODE_BIN -v)"
echo "cwd=$(pwd)"
echo "date=$(date)"

run_one() {
  local id="$1"
  local script="$2"
  local raw="$EV_ROOT/raw/$id"
  mkdir -p "$raw"
  {
    echo "$NODE_BIN $(pwd)/tests/upstream/$script"
  } >"$raw/command.txt"
  {
    echo "binary=$NODE_BIN"
    echo "cwd=$(pwd)"
    echo "script=$(pwd)/tests/upstream/$script"
    echo "pi-durable=$(node -p "require('./node_modules/@earendil-works/pi-durable/package.json').version")"
    echo "gitHEAD=$(git rev-parse HEAD)"
  } >"$raw/binary-or-cwd.txt"
  date >"$raw/timestamp.txt"
  set +e
  "$NODE_BIN" "tests/upstream/$script" >"$raw/stdout.log" 2>"$raw/stderr.log"
  local ec=$?
  set -e
  echo "exit_code=$ec" >"$raw/exit_code.txt"
  date >>"$raw/timestamp.txt"
  echo "RAN $id exit=$ec"
  return $ec
}

ec=0
run_one sqlite-session-persist sqlite-session-persist.mjs || ec=1
run_one background-worker-anchor background-worker-anchor.mjs || ec=1
run_one cancel-scopes cancel-scopes.mjs || ec=1
run_one tool-replay-safe-unsafe tool-replay-safe-unsafe.mjs || ec=1
run_one conversation-isolation conversation-isolation.mjs || ec=1
run_one view-reconnect-incremental view-reconnect-incremental.mjs || ec=1
run_one extension-allowlist extension-allowlist.mjs || ec=1

# extras
mkdir -p "$EV_ROOT/raw/approval-wait-restart" "$EV_ROOT/raw/cross-version-open"
run_one approval-wait-restart approval-wait-restart.mjs || true
cp tests/upstream/cross-version-open.txt "$EV_ROOT/raw/cross-version-open/NOT_RUN.txt"
{
  echo "binary=$NODE_BIN"
  echo "cwd=$(pwd)"
} >"$EV_ROOT/raw/cross-version-open/binary-or-cwd.txt"
echo "documented skip — see NOT_RUN.txt" >"$EV_ROOT/raw/cross-version-open/command.txt"
date >"$EV_ROOT/raw/cross-version-open/timestamp.txt"

exit $ec
