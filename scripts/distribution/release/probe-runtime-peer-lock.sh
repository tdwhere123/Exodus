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

# Verify the existing generated private dependencies. Only the reviewed
# package-version-specific optional typing peers change in the copy.
node "$fixture/scripts/distribution/runtime/imports.ts"
ROOT_FIXTURE="$fixture" node --input-type=module - <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
const file=path.join(process.env.ROOT_FIXTURE,'pnpm-workspace.yaml');
const source=fs.readFileSync(file,'utf8');
const replacements=[
  ['  # The desktop app installs these without a lockfile when it packages them, so\n  # pin the native passkey code that runs in its main process.\n  "electron-webauthn>@electron-webauthn/macos": "catalog:"\n  "@electron-webauthn/macos>objc-js": "catalog:"\n',
   '  # Pin the native passkey runtime; TypeScript is only a build-time typing peer\n  # in these reviewed releases, not an application runtime dependency.\n  "electron-webauthn>@electron-webauthn/macos": "catalog:"\n  "@electron-webauthn/macos>objc-js": "catalog:"\n  "electron-webauthn@1.3.1>typescript": "-"\n  "@electron-webauthn/macos@1.3.1>typescript": "-"\n'],
  ['packageExtensions:\n  electron-webauthn:\n    peerDependenciesMeta:\n      typescript:\n        optional: true\n  "@electron-webauthn/macos":\n    peerDependenciesMeta:\n      typescript:\n        optional: true\n','packageExtensions:\n']
];
let next=source;
for(const [before,after] of replacements){
  if(next.split(before).length!==2) throw new Error('Peer policy changed; review candidate manually');
  next=next.replace(before,after);
}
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
  (cd "$repo"; pnpm --dir "$fixture" --filter "@exodus/runtime-stage-$kind" list --prod --lockfile-only --json --depth 20) > "$fixture/$kind-graph.json"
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
function hasCompiler(node){
  if(!node || typeof node !== "object") return false;
  if(node.name==="typescript" || Object.hasOwn(node.dependencies??{}, "typescript")) return true;
  return Object.values(node.dependencies??{}).some(hasCompiler) || Object.values(node.optionalDependencies??{}).some(hasCompiler);
}
assert(!hasCompiler(importer), "Unexpected TypeScript runtime compiler in native graph");

console.log('Verified native root lock importer',kind,Object.keys(manifest.dependencies).length);
NODE
done
[[ "$(sha256sum "$fixture/pnpm-lock.yaml" | cut -d' ' -f1)" == "$after" ]]
# Compare exact native resolutions and the reviewed snapshot edges. This
# diagnostic does not replace the production deploy gate in CI.
REPO="$repo" ROOT_FIXTURE="$fixture" node --input-type=module - <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const {parseAllDocuments}=createRequire(path.join(process.env.REPO,'packages/shared/package.json'))('yaml');
const read=f=>parseAllDocuments(fs.readFileSync(f,'utf8')).map(doc=>{assert.equal(doc.errors.length,0);return doc.toJS()});
const before=read(path.join(process.env.ROOT_FIXTURE,'source-lock.txt')),after=read(path.join(process.env.ROOT_FIXTURE,'pnpm-lock.yaml'));
assert.equal(before.length,2);assert.equal(after.length,2);assert.deepEqual(after[0],before[0]);
const a=before[1],b=after[1];
const resolutions=x=>Object.fromEntries(Object.entries(x.packages).map(([name,entry])=>[name,entry.resolution]));
assert.deepEqual(resolutions(b),resolutions(a));
for(const k of ['patchedDependencies','catalogs','pnpmfileChecksum']) assert.deepEqual(b[k],a[k]);
for(const base of ['electron-webauthn@1.3.1','@electron-webauthn/macos@1.3.1']) {
  const keys=Object.keys(b.snapshots).filter(k=>k===base||k.startsWith(base+'('));
  assert.deepEqual(keys,[base]);
  for(const field of ['dependencies','optionalDependencies']) assert.ok(!Object.hasOwn(b.snapshots[base][field]??{},'typescript'));
}
for(const kind of ['desktop','merged']) assert.equal(b.importers['scripts/distribution/runtime/'+kind].dependencies['electron-webauthn'].version,'1.3.1');
console.log('Native package resolutions, root manager, and audited peer edges verified.');
NODE
# Log exact generated patch for review. No untracked or non-repository input.
printf 'BEGIN_GENERATED_ROOT_LOCK_DIFF\n'
diff -u --label a/pnpm-lock.yaml --label b/pnpm-lock.yaml "$fixture/source-lock.txt" "$fixture/pnpm-lock.yaml" || [[ $? == 1 ]]
printf 'END_GENERATED_ROOT_LOCK_DIFF\n'
printf 'BEGIN_GENERATED_WORKSPACE_DIFF\n'
diff -u --label a/pnpm-workspace.yaml --label b/pnpm-workspace.yaml "$repo/pnpm-workspace.yaml" "$fixture/pnpm-workspace.yaml" || [[ $? == 1 ]]
printf 'END_GENERATED_WORKSPACE_DIFF\n'
printf 'ROOT_LOCK_CANDIDATE_GENERATED source=%s before=%s after=%s\n' "$revision" "$source_hash" "$after"
printf 'Candidate requires graph/patch review and real deployment acceptance.\n'
