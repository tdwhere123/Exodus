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
run_one p02-persist p02-persist.mjs || ec=1
run_one p05-worker p05-worker.mjs || ec=1
run_one p06-cancel p06-cancel.mjs || ec=1
run_one p07-tool-replay p07-tool-replay.mjs || ec=1
run_one p04-multi-conv p04-multi-conv.mjs || ec=1
run_one p08-view-reconnect p08-view-reconnect.mjs || ec=1
run_one p09-ext-config p09-ext-config.mjs || ec=1

# extras
mkdir -p "$EV_ROOT/raw/approval-cross-restart" "$EV_ROOT/raw/cross-version-open"
run_one approval-cross-restart p-extra-approval-restart.mjs || true
cp tests/upstream/p-extra-cross-version.txt "$EV_ROOT/raw/cross-version-open/NOT_RUN.txt"
{
  echo "binary=$NODE_BIN"
  echo "cwd=$(pwd)"
} >"$EV_ROOT/raw/cross-version-open/binary-or-cwd.txt"
echo "documented skip — see NOT_RUN.txt" >"$EV_ROOT/raw/cross-version-open/command.txt"
date >"$EV_ROOT/raw/cross-version-open/timestamp.txt"

exit $ec
