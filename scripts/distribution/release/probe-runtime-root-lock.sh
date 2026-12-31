#!/usr/bin/env bash
# Diagnostic only: generate a candidate root lock in a disposable tracked-source
# copy, never alter the live checkout or production staging.
set -euo pipefail
repo=$(git rev-parse --show-toplevel)
revision=$(git -C "$repo" rev-parse HEAD)
expected=$(node -p 'require(process.argv[1]).packageManager.split("@").at(-1)' "$repo/package.json")
fixture=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/exodus-runtime-root.XXXXXX")
trap 'rm -rf -- "$fixture"' EXIT

# Only committed repository bytes: no node_modules, user data, or local settings.
git -C "$repo" archive HEAD | tar -x -C "$fixture"
cp "$fixture/pnpm-lock.yaml" "$fixture/source-lock.txt"
source_hash=$(sha256sum "$fixture/source-lock.txt" | cut -d' ' -f1)
workspace_hash=$(sha256sum "$repo/pnpm-workspace.yaml" | cut -d' ' -f1)
manifest_hash=$(sha256sum "$repo/package.json" | cut -d' ' -f1)
printf 'Root lock candidate source=%s pinned pnpm=%s before=%s\n' "$revision" "$expected" "$source_hash"
actual=$(cd "$repo"; pnpm --dir "$fixture" --version)
[[ "$actual" == "$expected" ]] || { printf 'NOT_VERIFIED (pnpm version)\n'; exit 0; }

# Generate exact private dependency roots from the existing production selectors.
node "$fixture/scripts/distribution/runtime-imports.ts" --write
node "$fixture/scripts/distribution/runtime-imports.ts"
ROOT_FIXTURE="$fixture" node --input-type=module - <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
const file=path.join(process.env.ROOT_FIXTURE,'pnpm-workspace.yaml');
const source=fs.readFileSync(file,'utf8');
const before='  - scripts\n';
const extension='packageExtensions:\n';
if(source.split(before).length!==2||source.split(extension).length!==2) throw new Error('Workspace layout changed; review candidate manually');
const next=source.replace(before,before+'  - scripts/distribution/runtime/*\n')
 .replace(extension,extension+'  electron-webauthn:\n    peerDependenciesMeta:\n      typescript:\n        optional: true\n  "@electron-webauthn/macos":\n    peerDependenciesMeta:\n      typescript:\n        optional: true\n');
fs.writeFileSync(file,next);
NODE
# Native resolver owns all lock changes. No lifecycle, ignore-manifest, trust-lockfile, or legacy fallback.
if ! (cd "$repo"; pnpm --dir "$fixture" install --lockfile-only --ignore-scripts --no-frozen-lockfile --store-dir "$fixture/store" --state-dir "$fixture/state"); then
  printf 'ROOT_LOCK_NOT_VERIFIED (native lock generation)\n'
  exit 0
fi
[[ "$(sha256sum "$repo/pnpm-lock.yaml" | cut -d' ' -f1)" == "$source_hash" ]]
[[ -f "$fixture/pnpm-lock.yaml" && ! -d "$fixture/node_modules" ]]
after=$(sha256sum "$fixture/pnpm-lock.yaml" | cut -d' ' -f1)
[[ "$after" != "$source_hash" ]]
printf 'CANDIDATE_ROOT_LOCK_SHA256=%s\n' "$after"
# Frozen readback ensures the actual native candidate is not silently rewritten.
if ! (cd "$repo"; pnpm --dir "$fixture" install --lockfile-only --ignore-scripts --frozen-lockfile --store-dir "$fixture/store" --state-dir "$fixture/state"); then
  printf 'ROOT_LOCK_NOT_VERIFIED (frozen readback)\n'
  exit 0
fi
[[ "$(sha256sum "$fixture/pnpm-lock.yaml" | cut -d' ' -f1)" == "$after" ]]
[[ ! -d "$fixture/node_modules" ]]
[[ "$(sha256sum "$repo/pnpm-lock.yaml" | cut -d' ' -f1)" == "$source_hash" ]]
[[ "$(sha256sum "$repo/pnpm-workspace.yaml" | cut -d' ' -f1)" == "$workspace_hash" ]]
[[ "$(sha256sum "$repo/package.json" | cut -d' ' -f1)" == "$manifest_hash" ]]
for kind in server desktop merged; do
  (cd "$repo"; pnpm --dir "$fixture" --filter "@exodus/runtime-stage-$kind" list --prod --lockfile-only --json --depth 0) > "$fixture/$kind-graph.json"
  ROOT_FIXTURE="$fixture" KIND="$kind" node --input-type=module - <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const root=process.env.ROOT_FIXTURE, kind=process.env.KIND;
const manifest=JSON.parse(fs.readFileSync(path.join(root,'scripts/distribution/runtime',kind,'package.json'),'utf8'));
const records=JSON.parse(fs.readFileSync(path.join(root,kind+'-graph.json'),'utf8'));
const importer=records.find(record=>record.name===manifest.name);
assert(importer,'Missing generated runtime importer');
assert.deepEqual(Object.keys(importer.dependencies??{}).sort(),Object.keys(manifest.dependencies).sort());
console.log('Verified native root lock importer',kind,Object.keys(manifest.dependencies).length);
NODE
done
# Log exact generated patch for review. No untracked or non-repository input.
printf 'BEGIN_GENERATED_ROOT_LOCK_DIFF\n'
diff -u --label a/pnpm-lock.yaml --label b/pnpm-lock.yaml "$fixture/source-lock.txt" "$fixture/pnpm-lock.yaml" || [[ $? == 1 ]]
printf 'END_GENERATED_ROOT_LOCK_DIFF\n'
printf 'ROOT_LOCK_CANDIDATE_GENERATED source=%s before=%s after=%s\n' "$revision" "$source_hash" "$after"
printf 'Candidate requires graph/patch review and real deployment acceptance.\n'
