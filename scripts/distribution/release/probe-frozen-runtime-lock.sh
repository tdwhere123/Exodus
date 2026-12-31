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
export FIXTURE="$fixture" EXPECTED_PNPM="$expected" SOURCE_REPO="$repo"

# Own errexit even though its observed result is diagnostic, not acceptance.
if timeout 120s bash -euo pipefail -s >"$fixture/probe.log" 2>&1 <<'PROBE'
phase() { printf '%s\n' "$1" > "$FIXTURE/phase"; }
# Vite+ selects the pinned pnpm from the invoking project. Keep the
# executable selection anchored there, while --dir directs actual operations
# to the isolated synthetic fixture.
probe_pnpm() {
  local cwd=$1
  shift
  (cd "$SOURCE_REPO"; pnpm --dir "$cwd" "$@")
}
phase version
cd "$FIXTURE"
actual=$(probe_pnpm "$FIXTURE" --version)
printf 'expected pnpm=%s actual=%s\n' "$EXPECTED_PNPM" "$actual"
[[ "$actual" == "$EXPECTED_PNPM" ]]

phase local-fixture
mkdir -p source/packages/runtime native/package peer/package
printf '%s\n' '{"name":"closure-peer","version":"1.0.0","main":"index.js"}' > peer/package/package.json
printf '%s\n' 'module.exports=1' > peer/package/index.js
tar -czf source/peer.tgz -C peer package
printf '%s\n' '{"name":"closure-native","version":"1.0.0","main":"index.js","peerDependencies":{"closure-peer":"^1.0.0"},"peerDependenciesMeta":{"closure-peer":{"optional":true}}}' > native/package/package.json
printf '%s\n' 'module.exports=2' > native/package/index.js
tar -czf source/native.tgz -C native package
# The executable's exact version was checked above; the synthetic package
# does not introduce a registry-backed package-manager dependency.
printf '%s\n' '{"name":"closure-root","private":true}' > source/package.json
printf '%s\n' 'packages:' '  - packages/*' > source/pnpm-workspace.yaml
node --input-type=module - <<'NODE'
import fs from 'node:fs';
fs.writeFileSync('source/packages/runtime/package.json',JSON.stringify({name:'closure-runtime',version:'1.0.0',private:true,dependencies:{'closure-native':'file:../../native.tgz'},devDependencies:{'closure-peer':'file:../../peer.tgz'}})+'\n');
NODE
args=(--offline --ignore-scripts --store-dir "$FIXTURE/store" --state-dir "$FIXTURE/state")
phase source-lock
probe_pnpm "$FIXTURE/source" install --lockfile-only "${args[@]}"
[[ -f source/pnpm-lock.yaml && ! -d source/node_modules && ! -d source/packages/runtime/node_modules ]]
source_hash=$(sha256sum source/pnpm-lock.yaml | cut -d' ' -f1)
verify_installed() {
  ATTEMPT="$1" node --input-type=module - <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const attempt=path.resolve(process.env.ATTEMPT);
const require=createRequire(path.join(attempt,'package.json'));
const pkg=require.resolve('closure-native/package.json');
const value=require('closure-native');
const data=JSON.parse(fs.readFileSync(pkg,'utf8'));
if(value!==2||data.name!=='closure-native'||data.version!=='1.0.0') throw new Error('Installed package identity mismatch');
for(const lookup of [require,createRequire(pkg)]){
  try { lookup.resolve('closure-peer'); throw new Error('Development-only optional peer was installed'); }
  catch(error) { if(error.code!=='MODULE_NOT_FOUND') throw error; }
}
const physicalRoot=path.join(attempt,'node_modules','closure-native');
if(!fs.lstatSync(physicalRoot).isDirectory()||fs.realpathSync(physicalRoot)!==physicalRoot) throw new Error('Hoisted physical package layout NOT_VERIFIED');
console.log('Verified installed production package and absent dev-only optional peer; physical path matches target');
NODE
}
for attempt in a b; do
  phase "deploy-$attempt"
  probe_pnpm "$FIXTURE/source" --filter closure-runtime deploy --prod --frozen-lockfile --node-linker hoisted "${args[@]}" "$FIXTURE/$attempt"
  [[ -f "$attempt/package.json" && -f "$attempt/pnpm-lock.yaml" && -d "$attempt/node_modules" ]]
  phase "installed-layout-$attempt"
  verify_installed "$attempt"
  stage_hash=$(sha256sum "$attempt/pnpm-lock.yaml" | cut -d' ' -f1)
  phase "frozen-readback-$attempt"
  probe_pnpm "$FIXTURE/$attempt" install --prod --frozen-lockfile --lockfile-only "${args[@]}"
  verify_installed "$attempt"
  [[ "$(sha256sum "$attempt/pnpm-lock.yaml" | cut -d' ' -f1)" == "$stage_hash" ]]
done
phase compare
[[ "$(sha256sum source/pnpm-lock.yaml | cut -d' ' -f1)" == "$source_hash" ]]
cmp a/pnpm-lock.yaml b/pnpm-lock.yaml
cmp a/package.json b/package.json
printf 'source lock sha256=%s\n' "$source_hash"
printf 'derived lock sha256='; sha256sum a/pnpm-lock.yaml | cut -d' ' -f1
phase graph-readback
probe_pnpm "$FIXTURE/a" list --prod --lockfile-only --json --depth 3 > result.json
node --input-type=module - <<'NODE'
import fs from 'node:fs';
const [project]=JSON.parse(fs.readFileSync('result.json','utf8'));
const root=project?.dependencies?.['closure-native'];
if (!root) throw new Error('Derived lock lacks selected production root');
if(root.dependencies?.['closure-peer']||project.dependencies?.['closure-peer']) throw new Error('Derived graph retained development-only optional peer');
console.log('Derived graph omits development-only optional peer');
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
  printf '### Frozen runtime lock probe: %s\n\n- pnpm: `%s`\n- Source: `%s`\n- Last probe phase: `%s`\n- Synthetic local archive and actual installed package identity only. This does not verify Exodus runtime closure, target native artifacts, or release readiness.\n\n' "$status" "$expected" "$revision" "$stage" >> "$GITHUB_STEP_SUMMARY"
fi
if [[ "$status" == NOT_VERIFIED ]]; then
  printf '::notice::Frozen runtime lock probe lock derivation is not verified (phase=%s); see diagnostic output.\n' "$stage"
fi
# The existing release smoke remains the gate. This experiment only reports its outcome.
