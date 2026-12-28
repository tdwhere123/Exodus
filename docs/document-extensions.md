# Build and run a text extension

## Standalone SDK

On Node `26.13.1` in an installed checkout, build a relocatable SDK directory (deliver the full
directory including licenses; extension authors need Node only and can work offline):

```bash
node scripts/extensions/build-sdk.mjs /tmp/exodus-kit
```

From an empty directory outside the checkout, create a provider (`events.json`) and a consumer
(`totals.json`), then build, test, publish, and serve:

```bash
cat >events.json <<'JSON'
{"manifest":{"apiVersion":1,"id":"studio.events","version":"1.0.0","provides":{"name":"studio.lines","major":2},"input":"document"},"title":"Event decoder","author":"Lab Studio","permissions":["selection","manualInput"],"program":{"apiVersion":1,"steps":[{"op":"jsonField","field":"events"}]},"tests":[{"input":"{\"events\":\"ok\"}","expected":"ok"}]}
JSON
cat >totals.json <<'JSON'
{"manifest":{"apiVersion":1,"id":"studio.totals","version":"1.0.0","provides":{"name":"studio.counts","major":1},"input":{"name":"studio.lines","major":2}},"title":"Event totals","author":"Lab Studio","view":"lines","navigation":true,"permissions":["selection","manualInput"],"program":{"apiVersion":1,"steps":[{"op":"countLines"}]},"tests":[{"input":"ok\nok","expected":"2 × ok"}]}
JSON
kit=/tmp/exodus-kit/exodus-sdk.mjs
for name in events totals; do
  node "$kit" build "$name.json" "$name.pkg" &&
  node "$kit" test "$name.pkg" &&
  node "$kit" publish "$name.pkg" ./source || exit 1
done
node "$kit" serve ./source 17859
```

The local publisher serves GET requests on loopback only (up to 64 immutable releases). `build`
prints the SHA-256 of the exact bytes — keep bytes untouched (even a trailing newline changes the
digest). Use synthetic data for public examples.

## Discovery, use, and updates

Start a Host with `EXODUS_EXTENSION_CATALOG_PORT=17859` (operator-configured only; Web clients
cannot supply an address). Open **Extensions → Discover from registry**, verify origin, digest,
service version, and inputs, install each version, approve `manualInput`, and enable both.

- **Local preview:** in **Event totals**, bind **Event decoder** as provider and preview up to
  4,096 characters with no model call. Providers must match service name and major version, take
  direct input, and be enabled; they receive only a string and no Host handles.
- **Editor selection:** grant the Bot access to both packages and the project, select text in
  **File on disk**, and invoke **Use an installed selection tool**. Only the final transformed
  selection attaches to **Ask in Main**; diagnostics and other materials require separate grants.
  Local error-term translation requires `document.extract` major 1.
- **Upgrade, rollback, withdraw:** bumping a version or permissions requires re-approval; failed
  trials preserve the active install; **Roll back** restores an older version; version changes or
  uninstalling clear grants and disable execution while keeping version history. Withdraw with
  `node "$kit" withdraw studio.events 1.1.0 ./source` and rediscover to apply (installed packages
  run offline until a withdrawal is observed).

## Operator-selected sources

For a signed registry, generate a keypair outside the served directory and configure the Host with
`EXODUS_EXTENSION_CATALOG_URL=http://127.0.0.1:17859` and `EXODUS_EXTENSION_CATALOG_KEY` (base64
SPKI), unsetting `EXODUS_EXTENSION_CATALOG_PORT`:

```bash
node "$kit" keygen publisher.pem
node "$kit" serve ./source 17859 publisher.pem
```

Behind an HTTPS reverse proxy, pass the public HTTPS origin as the final `serve` argument and
configure that origin on the Host (the SDK still binds loopback). The Host verifies Ed25519
signature, origin, expiry, sequence, and release digests on discovery/install (no background
polling).

Alternatively, set `EXODUS_EXTENSION_LOCAL_SOURCES` to a JSON array of up to 16 trusted entries
with `exodus-extension.json` at the directory/commit root or `package/exodus-extension.json` in an
npm tarball (read locally; never runs npm scripts or Git checkout):

```json
[
  { "kind": "directory", "path": "/srv/demo" },
  { "kind": "git", "path": "/srv/checkout", "commit": "0123456789012345678901234567890123456789" },
  { "kind": "npm", "path": "/srv/demo.tgz" }
]
```

## Isolated text functions

Use `node "$kit" build-ts size.json size-release.json` for a synchronous TypeScript expression
with erasable types (or plain `javascript` with `build`):

```json
{
  "manifest": {
    "apiVersion": 1,
    "id": "studio.size",
    "version": "1.0.0",
    "provides": { "name": "studio.characters", "major": 1 },
    "input": { "name": "studio.lines", "major": 2 }
  },
  "title": "Character count",
  "permissions": ["selection", "manualInput"],
  "component": "badge",
  "program": {
    "apiVersion": 1,
    "typescript": "(value: string): string => String(Array.from(value).length)"
  },
  "tests": [{ "input": "🌍!", "expected": "2" }]
}
```

Each invocation runs in a fresh QuickJS WASM instance inside the worker with no module loader,
native plugins, filesystem, network, or Host callbacks. Limits: 8 KiB source, 64 KiB input/output,
4 MiB guest heap (excluding WASM engine and Node worker), 100 ms cooperative VM deadline, 5 s Host
worker kill. Embedded tests run before install; `quickjs` requires `acceptScript: true` on install
or approval. Manual preview may return a passive `badge` (plain text ≤ 128 UTF-16 units;
client-owned rendering). Private installs (**Check package → Install privately**) and **Publish to
local catalog** stay local to the Host; Bot drafts require human review; only exact bundled bytes
identify the [shipped reference](../apps/server/src/observation/documentReference.ts).

## Optional inputs and SDK limits

- **Permissions order:** keep `selection` first; append `manualInput` (4,096-char no-Bot preview),
  `observationSummary` (file-listener event title transform), or both in that order. Add
  `navigation: true` for a per-space entry. Changing permissions requires a new version and
  re-approval. Title transforms receive only the authorized title (blank or oversized output fails
  delivery) and must be reauthorized after package replacement or enable/disable cycles.
- **SDK v1 limits:** [`documentPackage.ts`](../packages/observation-core/src/documentPackage.ts)
  allows 1–8 tests and ≤ 64 KiB JSON under a dotted lowercase ID (never `exodus.*`).
  [`documentProgram.ts`](../packages/observation-core/src/documentProgram.ts) allows ≤ 8 KiB
  declarative programs with up to 16 steps (`keepLines`, `replace`, `stripMarkdownHeadings`,
  `uppercase`, `lowercase`, `jsonField`, `countLines`), 64 KiB input/output, and 524,288 work
  units.
- **Delivery limits:** [`documentWorker.ts`](../apps/server/src/platform/process/documentWorker.ts)
  rejects Node single-executable applications (SEA); SEA Hosts can browse/export packages but
  cannot run trials, Host-publish, install, preview, or execute installed tools (the built-in
  translator does not need the worker). Verify packaged worker loading per target platform.
