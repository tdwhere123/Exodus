#!/usr/bin/env bash
set -euo pipefail

# Real Docker smoke verification for the Exodus managed-tools Linux image.
# Verifies:
#   1. Image label org.exodus.managed-tools=1
#   2. Hardened read-only container flags and empty /workspace bind mount
#   3. PowerShell 7 Core (pwsh) execution, stdin piping, and /workspace read/write
#   4. Bash (/bin/bash) execution, stdin piping, and /workspace read/write
#   5. Linux Git local repository init/diff/commit using temporary `git -c` identity only
#   6. In-flight command cancellation and complete container + temporary directory cleanup
#
# Never reads any user home files, host git config, or repository contents outside
# the optional image build context.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="${EXODUS_MANAGED_TOOLS_IMAGE:-exodus-managed-tools:1}"
BUILD_FIRST=0
CONTAINER_ID=""
WORKSPACE_DIR=""
CANCEL_EXEC_PID=""

# Prevent Git Bash / MSYS2 on Windows from rewriting Linux container paths such as
# /workspace or /bin/sleep into Windows paths.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"

usage() {
  cat <<'EOF'
Usage: smoke.sh [--image <image:tag>] [--build]

Options:
  --image <image:tag>  Docker image to verify (default: exodus-managed-tools:1)
  --build              Build native/managed-tools/Dockerfile into the image before testing
  -h, --help           Show this help message
EOF
}

log() {
  printf '[managed-tools-smoke] %s\n' "$*"
}

fail() {
  printf '[managed-tools-smoke] ERROR: %s\n' "$*" >&2
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --image)
      [ "$#" -ge 2 ] || fail "--image requires a value"
      IMAGE="$2"
      shift 2
      ;;
    --build)
      BUILD_FIRST=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown argument: $1"
      ;;
  esac
done

cleanup() {
  local rc=$?
  set +e
  if [ -n "$CANCEL_EXEC_PID" ]; then
    kill "$CANCEL_EXEC_PID" >/dev/null 2>&1 || true
    wait "$CANCEL_EXEC_PID" >/dev/null 2>&1 || true
    CANCEL_EXEC_PID=""
  fi
  if [ -n "$CONTAINER_ID" ]; then
    docker rm -f "$CONTAINER_ID" >/dev/null 2>&1 || true
    CONTAINER_ID=""
  fi
  if [ -n "$WORKSPACE_DIR" ] && [ -e "$WORKSPACE_DIR" ]; then
    rm -rf "$WORKSPACE_DIR" >/dev/null 2>&1 || true
  fi
  exit "$rc"
}

trap cleanup EXIT INT TERM

command -v docker >/dev/null 2>&1 || fail "docker CLI not found on PATH"

os_type="$(docker info --format '{{.OSType}}' 2>/dev/null || true)"
if [ "$os_type" != "linux" ]; then
  fail "Docker daemon must run Linux containers (got OSType='${os_type:-unknown}')"
fi

if [ "$BUILD_FIRST" -eq 1 ]; then
  log "Building image ${IMAGE} from ${SCRIPT_DIR}"
  docker build -t "$IMAGE" "$SCRIPT_DIR"
fi

log "Checking image presence and label org.exodus.managed-tools=1"
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  fail "Image '${IMAGE}' not found locally. Build it first or pass --build."
fi

label_value="$(docker image inspect --format '{{index .Config.Labels "org.exodus.managed-tools"}}' "$IMAGE")"
if [ "$label_value" != "1" ]; then
  fail "Expected image label org.exodus.managed-tools=1, got '${label_value}'"
fi

WORKSPACE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/exodus-managed-tools-smoke.XXXXXX")"
MOUNT_SOURCE="$WORKSPACE_DIR"
if command -v cygpath >/dev/null 2>&1; then
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      MOUNT_SOURCE="$(cygpath -w "$WORKSPACE_DIR")"
      ;;
  esac
fi

run_args=(
  --detach
  --read-only
  --tmpfs "/tmp:rw,nosuid,nodev"
  --cap-drop=ALL
  --security-opt=no-new-privileges
  --pids-limit=256
  --memory=1g
  --memory-swap=1g
  --workdir /workspace
  --env HOME=/tmp
  --mount "type=bind,source=${MOUNT_SOURCE},target=/workspace"
)

if [ -n "${EXODUS_MANAGED_TOOLS_USER:-}" ]; then
  run_args+=(--user "$EXODUS_MANAGED_TOOLS_USER")
elif [ "$(uname -s)" = "Linux" ] && [ "$(id -u)" -ne 0 ]; then
  # On native Linux with --cap-drop=ALL (no CAP_DAC_OVERRIDE), match the host
  # owner of the 0700 temporary workspace so /workspace is writable and cleanup
  # never leaves root-owned files behind.
  run_args+=(--user "$(id -u):$(id -g)")
fi

run_args+=(
  --entrypoint /bin/sleep
  "$IMAGE"
  infinity
)

log "Starting hardened container from ${IMAGE}"
CONTAINER_ID="$(docker run "${run_args[@]}")"
[ -n "$CONTAINER_ID" ] || fail "docker run did not return a container id"

log "Verifying read-only rootfs, writable /tmp, HOME=/tmp, and empty /workspace"
docker exec -i "$CONTAINER_ID" /bin/bash -c '
  set -euo pipefail
  [ "$(pwd)" = "/workspace" ]
  [ "${HOME:-}" = "/tmp" ]
  if touch /ro-rootfs-probe 2>/dev/null; then
    echo "root filesystem is unexpectedly writable" >&2
    exit 1
  fi
  printf "tmp-ok\n" > /tmp/tmp-write-probe
  [ "$(cat /tmp/tmp-write-probe)" = "tmp-ok" ]
  rm -f /tmp/tmp-write-probe
  if [ -n "$(ls -A /workspace)" ]; then
    echo "/workspace is not empty at startup" >&2
    exit 1
  fi
'

log "Verifying PowerShell 7 Core (pwsh) execution, stdin, and /workspace write"
pwsh_output="$(
  printf 'pwsh-stdin-ok\n' | docker exec -i "$CONTAINER_ID" pwsh -NoLogo -NoProfile -NonInteractive -Command '
    $ErrorActionPreference = "Stop"
    if ($PSVersionTable.PSVersion.Major -lt 7) {
      throw "Expected PowerShell 7+, got $($PSVersionTable.PSVersion)"
    }
    if (-not $IsLinux) {
      throw "Expected Linux PowerShell runtime"
    }
    $stdinLine = [Console]::In.ReadLine()
    if ($stdinLine -ne "pwsh-stdin-ok") {
      throw "Unexpected stdin line: $stdinLine"
    }
    Set-Content -Path "/workspace/pwsh-check.txt" -Value "pwsh:$($PSVersionTable.PSVersion):$stdinLine" -Encoding utf8NoBOM
    Write-Output "pwsh-$($PSVersionTable.PSVersion)"
  '
)"
log "Detected ${pwsh_output}"
[ -f "${WORKSPACE_DIR}/pwsh-check.txt" ] || fail "Host did not see /workspace/pwsh-check.txt written by pwsh"
grep -Fq "pwsh-stdin-ok" "${WORKSPACE_DIR}/pwsh-check.txt" || fail "Unexpected content in pwsh-check.txt"

log "Verifying Bash (/bin/bash) execution, stdin, and /workspace read/write"
bash_output="$(
  printf 'bash-stdin-ok\n' | docker exec -i "$CONTAINER_ID" /bin/bash -c '
    set -euo pipefail
    IFS= read -r stdin_line
    [ "$stdin_line" = "bash-stdin-ok" ]
    grep -Fq "pwsh-stdin-ok" /workspace/pwsh-check.txt
    printf "bash:%s:%s\n" "$BASH_VERSION" "$stdin_line" > /workspace/bash-check.txt
    printf "bash-%s\n" "$BASH_VERSION"
  '
)"
log "Detected ${bash_output}"
[ -f "${WORKSPACE_DIR}/bash-check.txt" ] || fail "Host did not see /workspace/bash-check.txt written by bash"
grep -Fq "bash-stdin-ok" "${WORKSPACE_DIR}/bash-check.txt" || fail "Unexpected content in bash-check.txt"

log "Verifying Linux Git local repository read/write with temporary git -c identity"
git_version="$(
  docker exec -i "$CONTAINER_ID" /bin/bash -c '
    set -euo pipefail
    global_cfg="$(git config --global --list 2>/dev/null || true)"
    if [ -n "$global_cfg" ]; then
      echo "Unexpected global git config inside container: $global_cfg" >&2
      exit 1
    fi
    git init --quiet /workspace/repo
    printf "line-1-from-bash\n" > /workspace/repo/notes.txt
    git -C /workspace/repo add notes.txt
    git -C /workspace/repo \
      -c user.name="Exodus Smoke" \
      -c user.email="smoke@example.invalid" \
      commit --quiet -m "initial commit from bash"
    git --version
  '
)"
log "Detected ${git_version}"

docker exec -i "$CONTAINER_ID" pwsh -NoLogo -NoProfile -NonInteractive -Command '
  $ErrorActionPreference = "Stop"
  Add-Content -Path "/workspace/repo/notes.txt" -Value "line-2-from-pwsh" -Encoding utf8NoBOM
  $diff = & git -C /workspace/repo diff -- notes.txt
  if ($LASTEXITCODE -ne 0 -or ($diff -join "`n") -notmatch "line-2-from-pwsh") {
    throw "Expected git diff to show line-2-from-pwsh"
  }
  & git -C /workspace/repo add notes.txt
  if ($LASTEXITCODE -ne 0) { throw "git add failed" }
  & git -C /workspace/repo -c user.name="Exodus Smoke" -c user.email="smoke@example.invalid" commit --quiet -m "second commit from pwsh"
  if ($LASTEXITCODE -ne 0) { throw "git commit failed" }
  $count = (& git -C /workspace/repo rev-list --count HEAD).Trim()
  if ($count -ne "2") {
    throw "Expected 2 commits, got $count"
  }
  $status = (& git -C /workspace/repo status --porcelain)
  if (-not [string]::IsNullOrWhiteSpace(($status -join ""))) {
    throw "Expected clean git working tree after commits"
  }
'

[ -f "${WORKSPACE_DIR}/repo/notes.txt" ] || fail "Host did not see /workspace/repo/notes.txt"
grep -Fq "line-1-from-bash" "${WORKSPACE_DIR}/repo/notes.txt" || fail "Missing bash commit content in host workspace"
grep -Fq "line-2-from-pwsh" "${WORKSPACE_DIR}/repo/notes.txt" || fail "Missing pwsh commit content in host workspace"

log "Verifying in-flight command cancellation and container cleanup"
docker exec -i "$CONTAINER_ID" /bin/bash -c 'printf ready > /tmp/cancel-probe.ready; exec sleep 300' >/dev/null 2>&1 &
CANCEL_EXEC_PID=$!

probe_ready=0
for _ in $(seq 1 50); do
  if docker exec "$CONTAINER_ID" test -f /tmp/cancel-probe.ready >/dev/null 2>&1; then
    probe_ready=1
    break
  fi
  sleep 0.2
done
[ "$probe_ready" -eq 1 ] || fail "In-flight cancellable command did not start within timeout"

cancelled_id="$CONTAINER_ID"
docker rm -f "$cancelled_id" >/dev/null
CONTAINER_ID=""

exec_exited=0
for _ in $(seq 1 75); do
  if ! kill -0 "$CANCEL_EXEC_PID" >/dev/null 2>&1; then
    exec_exited=1
    break
  fi
  sleep 0.2
done
if [ "$exec_exited" -ne 1 ]; then
  fail "Cancelled docker exec process did not exit promptly after container removal"
fi

if wait "$CANCEL_EXEC_PID"; then
  CANCEL_EXEC_PID=""
  fail "Expected cancelled docker exec to exit non-zero, got 0"
fi
CANCEL_EXEC_PID=""

if docker container inspect "$cancelled_id" >/dev/null 2>&1; then
  fail "Container ${cancelled_id} still exists after cancellation cleanup"
fi

remaining_containers="$(docker ps -aq --filter "id=${cancelled_id}")"
if [ -n "$remaining_containers" ]; then
  fail "Container ${cancelled_id} still listed by docker ps -a after cleanup"
fi

rm -rf "$WORKSPACE_DIR"
[ ! -e "$WORKSPACE_DIR" ] || fail "Temporary workspace directory ${WORKSPACE_DIR} still exists after cleanup"
WORKSPACE_DIR=""

log "All managed-tools smoke checks passed for ${IMAGE}"
