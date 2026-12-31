#!/usr/bin/env bash
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
expected=$(node -p 'require(process.argv[1]).packageManager.split("@").at(-1)' "$repo/package.json")
revision=$(git -C "$repo" rev-parse HEAD)
if ! fixture=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/exodus-frozen-lock.XXXXXX"); then
  printf 'Frozen runtime lock probe: NOT_VERIFIED (fixture setup, source=%s)\n' "$revision"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    printf '### Frozen runtime lock probe: NOT_VERIFIED (fixture setup)\n' >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 0
fi
trap 'rm -rf -- "$fixture"' EXIT
export FIXTURE="$fixture" EXPECTED_PNPM="$expected"

# Own errexit even though its observed result is diagnostic, not acceptance.
if timeout 120s bash -euo pipefail -s >"$fixture/probe.log" 2>&1 <<'PROBE'
phase() { printf '%s\n' "$1" > "$FIXTURE/phase"; }
phase version
cd "$FIXTURE"
actual=$(pnpm --version)
printf 'expected pnpm=%s actual=%s\n' "$EXPECTED_PNPM" "$actual"
[[ "$actual" == "$EXPECTED_PNPM" ]]

phase local-fixture
mkdir -p source/packages/runtime native/package peer/package
printf '%s\n' '{"name":"closure-peer","version":"1.0.0","main":"index.js"}' > peer/package/package.json
printf '%s\n' 'module.exports=1' > peer/package/index.js
tar -czf peer.tgz -C peer package
printf '%s\n' '{"name":"closure-native","version":"1.0.0","main":"index.js","peerDependencies":{"closure-peer":"^1.0.0"},"peerDependenciesMeta":{"closure-peer":{"optional":true}}}' > native/package/package.json
printf '%s\n' 'module.exports=2' > native/package/index.js
tar -czf native.tgz -C native package
# The executable's exact version was checked above; the synthetic package
# does not introduce a registry-backed package-manager dependency.
printf '%s\n' '{"name":"closure-root","private":true}' > source/package.json
printf '%s\n' 'packages:' '  - packages/*' 'injectWorkspacePackages: true' > source/pnpm-workspace.yaml
node --input-type=module - <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
const root=process.env.FIXTURE;
fs.writeFileSync('source/packages/runtime/package.json',JSON.stringify({name:'closure-runtime',version:'1.0.0',private:true,dependencies:{'closure-native':`file:${path.join(root,'native.tgz')}`},devDependencies:{'closure-peer':`file:${path.join(root,'peer.tgz')}`}})+'\n');
NODE
args=(--offline --ignore-scripts --store-dir "$FIXTURE/store" --state-dir "$FIXTURE/state")
phase source-lock
(cd source; pnpm install --lockfile-only "${args[@]}")
[[ -f source/pnpm-lock.yaml && ! -d source/node_modules && ! -d source/packages/runtime/node_modules ]]
source_hash=$(sha256sum source/pnpm-lock.yaml | cut -d' ' -f1)
for attempt in a b; do
  phase "deploy-$attempt"
  (cd source; pnpm --filter closure-runtime deploy --prod --frozen-lockfile --lockfile-only --node-linker hoisted "${args[@]}" "$FIXTURE/$attempt")
  [[ -f "$attempt/package.json" && -f "$attempt/pnpm-lock.yaml" && ! -d "$attempt/node_modules" ]]
  stage_hash=$(sha256sum "$attempt/pnpm-lock.yaml" | cut -d' ' -f1)
  phase "frozen-readback-$attempt"
  (cd "$attempt"; pnpm install --prod --frozen-lockfile --lockfile-only "${args[@]}")
  [[ ! -d "$attempt/node_modules" ]]
  [[ "$(sha256sum "$attempt/pnpm-lock.yaml" | cut -d' ' -f1)" == "$stage_hash" ]]
done
phase compare
[[ "$(sha256sum source/pnpm-lock.yaml | cut -d' ' -f1)" == "$source_hash" ]]
cmp a/pnpm-lock.yaml b/pnpm-lock.yaml
cmp a/package.json b/package.json
printf 'source lock sha256=%s\n' "$source_hash"
printf 'derived lock sha256='; sha256sum a/pnpm-lock.yaml | cut -d' ' -f1
phase graph-readback
(cd a; pnpm list --prod --lockfile-only --json --depth 3) > result.json
node --input-type=module - <<'NODE'
import fs from 'node:fs';
const [project]=JSON.parse(fs.readFileSync('result.json','utf8'));
const root=project?.dependencies?.['closure-native'];
if (!root) throw new Error('Derived lock lacks selected production root');
console.log(`dev-only optional peer retained=${Boolean(root.dependencies?.['closure-peer']||project.dependencies?.['closure-peer'])}`);
NODE
phase complete
PROBE
then
  status=SUPPORTED_FIXTURE
else
  status=NOT_VERIFIED
fi
stage=$(cat "$fixture/phase" 2>/dev/null || printf unknown)
cat "$fixture/probe.log"
printf 'Frozen runtime lock probe: %s (phase=%s, source=%s, pnpm=%s)\n' "$status" "$stage" "$revision" "$expected"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf '### Frozen runtime lock probe: %s\n\n- pnpm: `%s`\n- Source: `%s`\n- Last probe phase: `%s`\n- Synthetic local archive only. This does not verify Exodus runtime closure, target native artifacts, or release readiness.\n\n' "$status" "$expected" "$revision" "$stage" >> "$GITHUB_STEP_SUMMARY"
fi
if [[ "$status" == NOT_VERIFIED ]]; then
  printf '::notice::Frozen runtime lock probe lock derivation is not verified (phase=%s); see diagnostic output.\n' "$stage"
fi
# The existing release smoke remains the gate. This experiment only reports its outcome.
