#!/usr/bin/env bash
# Approved, exact-product, no-credential T00 collection after the normal protected deb install.
set -euo pipefail
umask 077

harness="$(dirname -- "$0")"
repo="$(pwd -P)"
revision="$(git rev-parse HEAD)"
collector="$(cat "$harness/revision")"
[[ "$revision" == "$EXPECTED_REVISION" && "$collector" == "$EXPECTED_COLLECTOR" ]]
[[ "$revision" =~ ^[a-f0-9]{40}$ && "$collector" =~ ^[a-f0-9]{40}$ ]]
[[ "$RUNNER_ENVIRONMENT" == github-hosted && "$RUNNER_OS" == Linux && "$RUNNER_ARCH" == X64 ]]
[[ "$(id -u)" != 0 && "$(realpath -e "$RUNNER_TEMP")" == "$RUNNER_TEMP" ]]
pinned_node="$(vp exec node -p 'process.execPath')"
export PATH="$(dirname -- "$pinned_node"):$PATH"
[[ "$(node --version)" == "v$(jq -r '.engines.node' package.json)" ]]

executable="$(cat "$RUNNER_TEMP/exodus-native-executable")"
[[ "$executable" =~ ^/opt/[^/]+/exodus$ ]]
payload="$(dirname -- "$executable")/resources/app.asar"
entry="$repo/apps/server/dist/bin.mjs"
mapfile -d '' -t debs < <(find "$RUNNER_TEMP/exodus-native-package" -maxdepth 1 -type f -name '*.deb' -print0)
[[ "${#debs[@]}" -eq 1 && -f "$entry" && -f "$payload" && ! -L "$payload" && ! -w "$payload" ]]
digest() { sha256sum -- "$1" | cut -d ' ' -f 1; }
exe_sha="$(digest "$executable")"
server_sha="$(digest "$entry")"
dist_bytes="$(find apps/web/dist -type f -printf '%s\n' | awk '{n+=$1} END {printf "%.0f\n",n}')"
[[ "$dist_bytes" -gt 0 ]]
jq -nc \
  --arg src "$revision" --arg harness "$collector" --arg deb "$(digest "${debs[0]}")" \
  --arg exe "$exe_sha" --arg app "$(digest "$payload")" --arg server "$server_sha" \
  --arg node "$(node --version)" --arg pnpm "$(pnpm --version)" \
  --arg kernel "$(uname -sr)" --arg image "${ImageVersion:-unknown}" --argjson cpus "$(nproc)" \
  --argjson debBytes "$(stat -c '%s' "${debs[0]}")" --argjson appBytes "$(stat -c '%s' "$payload")" \
  --argjson webDistBytes "$dist_bytes" \
  '{kind:"provenance",sourceSha:$src,collectorSha:$harness,debSha256:$deb,exeSha256:$exe,
    appAsarSha256:$app,serverEntrySha256:$server,debBytes:$debBytes,appAsarBytes:$appBytes,
    webDistRawBytes:$webDistBytes,node:$node,pnpm:$pnpm,kernel:$kernel,runnerImage:$image,logicalCpus:$cpus}'

private="$(mktemp -d "$RUNNER_TEMP/exodus-xvfb-XXXXXXXX")"
short="$(mktemp -d /tmp/exodus-bench.XXXXXXXX)"
trap 'rm -rf -- "$private" "$short"' EXIT
mkdir -m 700 "$private/home"
overall=0

sample() {
  local label="$1" program="$2" secs="$3" expected_sha="$4" predicate="$5" projection="$6"
  shift 6
  local rc=0 stage=unknown fixture_requests=null terminal_exit=null
  local stage_file="$private/$label.stage" frame="$private/$label.json"
  install -m 600 /dev/null "$stage_file"
  install -m 600 /dev/null "$private/authority"
  env -i PATH="$PATH" HOME="$private/home" TMPDIR="$short" TZ=UTC LANG=C.UTF-8 CI=true \
    RUNNER_TEMP="$RUNNER_TEMP" EXODUS_BENCH_XAUTHORITY="$private/authority" EXODUS_BENCH_STAGE_FD=3 \
    xvfb-run -a --auth-file="$private/authority" --server-args='-screen 0 1440x900x24 -nolisten tcp' \
    bash -c '
      exec 3>>"$1"; shift
      printf "xvfb-started\n" >&3
      xdpyinfo -display "$DISPLAY" >/dev/null 2>&1 || { printf "display-auth\n" >&3; exit 1; }
      exec "$@"
    ' benchmark "$stage_file" python3 "$harness/owned-desktop-run.py" --seconds "$secs" \
    --runner "$harness/$program" -- --repo "$repo" --runs 2 --source-sha "$revision" "$@" \
    > "$frame" 2>/dev/null || rc=$?
  if [[ "$rc" -eq 0 ]] && jq -e --arg rev "$revision" --arg sha "$expected_sha" \
    "(.schemaVersion == 1 and .sourceSha == \$rev and .status == \"measured\" and
      .artifactSha256 == \$sha and .repetitions == 2) and ($predicate)" "$frame" >/dev/null 2>&1; then
    jq -c --arg label "$label" "{kind:\"measurement\",probe:\$label,sourceSha,status,environment} + ($projection)" "$frame"
  else
    if [[ "$rc" -eq 0 ]]; then
      stage=evidence-validation
    else
      stage="$(tail -n 1 -- "$stage_file" | sed -E 's/^(entered|failed)://')"
      case "$stage" in
        xvfb-started|display-auth|arguments|executable|playwright-import|profile|xvfb-authority|electron-launch|first-window|actionable-ui|renderer-readiness|cleanup|server-readiness|workload-preflight|renderer-verification|idle-sample|workload-spec|host-identity|main-histories|terminal-journey|workload-cleanup) ;;
        b8-owner|b8-shipped-pi|b8-shipped-pi-placement|b8-shipped-pi-version|b8-shipped-pi-digest|b8-session-issue|b8-ticket|b8-rpc-dependencies) ;;
        b8-local-endpoint|b8-local-provider-file|b8-rpc-connect|b8-provider-update|b8-provider-readiness|b8-history-create|b8-history-send|b8-history-send-model-unavailable) ;;
        b8-history-commit|b8-history-projection|b8-history-replay|b8-request-count|b8-native-workload|b8-endpoint-cleanup) ;;
        b8-terminal-history-receipts|b8-terminal-visible-histories|b8-terminal-identity|b8-terminal-detach) ;;
        b8-terminal-first-route|b8-terminal-first-keyboard|b8-terminal-first-view|b8-terminal-first-surface|b8-terminal-first-live) ;;
        b8-terminal-second-route|b8-terminal-second-keyboard|b8-terminal-second-view|b8-terminal-second-surface|b8-terminal-second-live) ;;
        b8-terminal-metadata|b8-terminal-ownership|b8-terminal-refocus|b8-terminal-return-idle) ;;
        b8-terminal-exit-a-snapshot|b8-terminal-exit-a-click|b8-terminal-exit-a-frame) ;;
        b8-terminal-exit-b-snapshot|b8-terminal-exit-b-click|b8-terminal-exit-b-frame) ;;
        b8-terminal-exit-a-kernel|b8-terminal-exit-a-survivor|b8-terminal-exit-a-view) ;;
        b8-terminal-exit-b-kernel|b8-terminal-exit-b-survivor|b8-terminal-exit-b-view) ;;
        *) stage=unknown;;
      esac
    fi
    if [[ "$label" == b8-idle-memory && "$rc" -ne 0 ]]; then
      fixture_requests="$(jq -ers --arg stage "$stage" '
        select(length == 1) | .[0] |
        select(.schemaVersion == 1 and .metric == "idle-memory" and .status == "not_verified"
          and .failureStage == $stage and .samples == []) |
        .fixtureRequests | select(type == "number" and . >= 0 and . <= 9007199254740991 and floor == .)
      ' "$frame" 2>/dev/null)" || fixture_requests=null
      terminal_exit="$(jq -ec --arg stage "$stage" '
        def bounded($max): if type == "number" and . >= 0 and . <= $max and floor == . then . else null end;
        select(.schemaVersion == 1 and .metric == "idle-memory" and .status == "not_verified"
          and .failureStage == $stage and .samples == []
          and ($stage | test("^b8-terminal-exit-[ab]-(snapshot|click|frame)$"))) |
        .terminalExit | select(type == "object") |
        {snapshot:(.snapshot == true),click:(.click == true),remainingMs:(.remainingMs|bounded(8000)),
         otherFrames:(.otherFrames|bounded(8)),
         outcome:(.outcome as $v | if ["second_snapshot","remove","exited","timeout","stream_error","stream_end"] | index($v)
           then $v else "unavailable" end),
         rpc:(.rpc | if type == "object" then
           {socketsObserved:(.socketsObserved|bounded(8)),socketClosed:(.socketClosed == true),
            matching:(.matching|bounded(8)),other:(.other|bounded(8)),success:(.success|bounded(8)),
            denied:(.denied|bounded(8)),rejected:(.rejected|bounded(8))}
           else null end)}
      ' "$frame" 2>/dev/null)" || terminal_exit=null
    fi
    jq -nc --arg label "$label" --arg stage "$stage" --argjson code "$rc" --argjson requests "$fixture_requests" --argjson terminal "$terminal_exit" \
      '{kind:"measurement",probe:$label,status:"NOT_VERIFIED",failureStage:$stage,exitCode:$code}
       + (if $requests == null then {} else {fixtureRequests:$requests} end)
       + (if $terminal == null then {} else {terminalExit:$terminal} end)'
    overall=1
  fi
}

positive='type == "number" and . > 0'
startup_projection='{samples:[.samples[] | {run,name,value,unit}]}'
sample b1-server bench-startup.mjs 140 "$server_sha" \
  ".metric == \"host-startup\" and .scenario == \"server\" and
   ([.samples[] | select(.name == \"serverDescriptorReady\" and .unit == \"ms\" and (.value | $positive)) | .run] | sort) == [1,2]" \
  "$startup_projection" --mode server
sample b1-desktop bench-startup.mjs 165 "$exe_sha" \
  ".metric == \"host-startup\" and .scenario == \"desktop\" and
   ([.samples[] | select(.name == \"windowActionable\" and .unit == \"ms\" and (.value | $positive)) | .run] | sort) == [1,2]" \
  "$startup_projection" --mode desktop --executable "$executable" --native-workload
sample b8-idle-memory bench-idle-memory.mjs 650 "$exe_sha" \
  ".metric == \"idle-memory\" and .scenario == \"desktop\" and .idleSeconds == 60 and
   ([.groups[] | select(.scenario == \"cold-idle\" and .status == \"measured\" and (.totalRssKiB | $positive)) | .run] | sort) == [1,2] and
   ([.groups[] | select(.scenario == \"post-work-idle\" and .status == \"measured\" and (.totalRssKiB | $positive)) | .run] | sort) == [1,2] and
   ([.groups[] | select(.scenario == \"post-work-journey\" and .proof.osConfirmedTerminalExits == 2 and .proof.durableMainHistories == 4) | .run] | sort) == [1,2]" \
  '{idleSeconds,groups:[.groups[] |
    if .scenario == "post-work-journey" then {run,scenario,proof:{osConfirmedTerminalExits:.proof.osConfirmedTerminalExits,durableMainHistories:.proof.durableMainHistories}}
    else {run,scenario,totalRssKiB,totalPssKiB,processes,roles} end]}' \
  --mode desktop --executable "$executable" --native-workload --idle-seconds 60 --workload "$harness/idle-journey.json"

exit "$overall"
