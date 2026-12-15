# Build and run a text extension

## Standalone SDK

The maintainer uses Node 26.13.1 in the installed checkout to produce a
relocatable directory. Give the complete directory to the author, including
the licenses. The author needs Node alone and can work offline.

```bash
node scripts/exodus/extensions/build-sdk.mjs /tmp/exodus-kit
```

From an empty directory outside the checkout, save these two files. The first
package provides a versioned event decoder. The second counts repeated lines.
Its tests use the output contract of the decoder and run independently.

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

The local publisher serves GET requests on loopback only. It holds up to 64
immutable releases. The build command creates a new file and prints its SHA-256.
Keep the exact bytes. Even a trailing newline changes the digest. Examples
are public, so use synthetic data.

## Discovery and use

Start a separate Node Host with `EXODUS_EXTENSION_CATALOG_PORT=17859` in
its environment. Only the Host operator chooses the port. The Web client
cannot supply an address. With operation and settings access, open
**Extensions** and choose **Discover from registry**. Confirm the origin,
digest, service version and requested inputs. Install each version separately,
approve manual input and enable both extensions.

In **Event totals**, select **Event decoder** as the input provider. Preview
`{"events":"bug\nok\nbug"}` to get two rows, `2 × bug` and `1 × ok`.
The preview accepts up to 4,096 characters and uses no model. Replacing the
provider requires an explicit choice. A compatible provider has the same
service name and major version and takes direct input. An absent or disabled
provider prevents the call. The service receives a string and no Host handles.

For an editor request, grant the same Bot access to both packages and the
project. In **File on disk**, select the saved JSON text, choose the Bot and
**Use an installed selection tool**, then select the counter and decoder.
**Ask in Main** makes a real model request. Only the final transformation of
the selection is attached. Other checked materials such as diagnostics are
authorized separately. A program can return its input unchanged. Review the
program before sharing. Local translation of known error terms requires
`document.extract` major 1.

## Replace or withdraw

Change the decoder version to `1.1.0`, append `observationSummary` to
permissions, then build to a new file, test, publish and discover again.
Decline or approve the extra permission at installation. A failed trial
leaves the previous installation intact. Choose **Roll back** on the old
version to restore it. Changing versions or uninstalling clears grants and
disables execution. Uninstalling retains the version history.

```bash
node "$kit" withdraw studio.events 1.1.0 ./source
```

Discover again to apply the withdrawal. The Host rechecks the live index
on installation. Installed packages can run offline until a withdrawal is
observed. The port-only example uses an unsigned loopback source. Author
names are self-declared.

## Operator-selected sources

For a signed local registry, generate a publishing key outside the served
directory and copy its printed public key to the consuming Host over a
trusted channel. Keep the private key on the publisher.

```bash
node "$kit" keygen publisher.pem
node "$kit" serve ./source 17859 publisher.pem
```

Configure the consuming Host with `EXODUS_EXTENSION_CATALOG_URL=http://127.0.0.1:17859`
and `EXODUS_EXTENSION_CATALOG_KEY` set to the printed base64 SPKI. Unset
`EXODUS_EXTENSION_CATALOG_PORT`. For an HTTPS reverse proxy, pass the exact
public HTTPS origin as the final serve argument and configure that origin
on the Host. The SDK still listens on loopback. The Host checks the Ed25519
signature, origin, expiry, sequence and release digests. Discovery and
installation refresh the registry. There is no background polling.

The operator can also set `EXODUS_EXTENSION_LOCAL_SOURCES` to a JSON array
of up to 16 trusted locations. Replace the sample paths and Git object ID.

```json
[
  { "kind": "directory", "path": "/srv/demo" },
  { "kind": "git", "path": "/srv/checkout", "commit": "0123456789012345678901234567890123456789" },
  { "kind": "npm", "path": "/srv/demo.tgz" }
]
```

Place the built `exodus-extension.json` at the directory or commit root,
or at `package/exodus-extension.json` inside the npm archive. The Host reads
the artifact locally. It never runs npm installation scripts or a Git checkout.

## Isolated text functions

Use `build-ts` for a synchronous TypeScript expression with erasable types.
This example counts Unicode code points in a decoder result. Save it as
`size.json`, then run `node "$kit" build-ts size.json size-release.json`.
Use the compiled release for testing and publication. Plain JavaScript
uses the `javascript` field and the ordinary `build` command.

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

Each sample or invocation uses a fresh QuickJS WASM instance in the worker.
No module loader, native plugin, filesystem, network or Host callbacks are
provided. Source is limited to 8 KiB, input and output to 64 KiB each.
The 4 MiB guest allocation limit excludes the WASM engine and Node worker.
The VM checks a 100 ms deadline cooperatively. The Host terminates a worker
after five seconds. Tests run against embedded examples before installation.
The `quickjs` runtime requires explicit `acceptScript: true` on installation
or approval. A manual preview can return a passive `badge` with a single
nonempty plain text label up to 128 UTF-16 units. Rendering is client-owned.

For a private package, paste its JSON in **Document package JSON**, choose
**Check package** and **Install privately**. **Publish to local catalog**
only shares a release within this Host. Bot drafts require human review
and approval of the tested bytes. Only exact bundled bytes identify the
[shipped reference](../../apps/server/src/observation/documentReference.ts).

## Optional inputs

Keep `selection` first. Append `manualInput` to offer a local text preview,
`observationSummary` to transform file event titles, or both in that order.
Use a new version when changing permissions. Installation requires approval
of the new inputs. The preview accepts up to 4,096 characters and uses no Bot.
Add `navigation: true` alongside `permissions` to offer a per-space entry.

To use a direct-input title transform, enable the package, grant the Bot access and select
that installed version when authorizing a file listener. The program receives
only the authorized event title. A blank or oversized title fails the delivery.
The listener keeps recording facts when the Bot loses package access.
Reauthorize the listener after replacing the package or cycling its enabled state.

## SDK v1 limits

The [package](../../packages/observation-core/src/documentPackage.ts) accepts
1–8 test cases and up to 64 KiB of JSON. Use your own dotted lowercase ID.
Avoid the reserved `exodus.*` namespace. The [program](../../packages/observation-core/src/documentProgram.ts)
in its declarative form accepts up to 8 KiB and 16 steps drawn from `keepLines`, `replace`,
`stripMarkdownHeadings`, `uppercase`, `lowercase`, `jsonField` (top-level string) and `countLines` (nonblank line frequencies). The interpreter limits
input and output to 64 KiB each and work to 524,288 units per run.

## Delivery limits

The [worker](../../apps/server/src/platform/process/documentWorker.ts) rejects
Node single-executable applications (SEA). Those Hosts can browse and export
packages but cannot run trials, publish through the Host, install, preview,
process selections with installed tools or transform event titles. The
trusted built-in translator does not require that worker. Desktop launches
the server module under Electron in Node mode or a separate WSL Node runtime.
The SEA guard does not establish packaged worker support. Verify worker
loading from the packaged application on each target platform.
