# Build a local document extension

Use a checkout with workspace dependencies installed and the Node version in
[pins.json](../../pins.json). The [SDK](../../packages/observation-core/package.json)
is a private workspace package. Run this from the repository root in Bash.
The server workspace resolves the SDK import. No running Host or Bot is needed.

```bash
out=$(mktemp -d)
(
  cd apps/server || exit 1
  node --input-type=module <<'JS'
import { buildDocumentPackage, trialDocumentPackage } from "@exodus/observation-core/documentPackage";

const json = buildDocumentPackage({
  manifest: {
    apiVersion: 1,
    id: "example.todo",
    version: "1.0.0",
    provides: { name: "document.extract", major: 1 },
    input: "document",
  },
  title: "TODO lines",
  author: "Example Studio",
  permissions: ["selection"],
  program: { apiVersion: 1, steps: [{ op: "keepLines", contains: "TODO" }] },
  tests: [{ input: "done\nTODO fix", expected: "TODO fix" }],
});
const trial = trialDocumentPackage(json);
if (!trial.passed) throw new Error(JSON.stringify(trial));
process.stdout.write(json);
JS
) > "$out/example.todo.json" && sha256sum "$out/example.todo.json"
```

The trial runs the embedded examples locally. Keep the printed SHA-256 and
the exact UTF-8 file. Even a trailing newline changes the digest. Use synthetic
examples because anyone receiving the package can read them.

## Install and use

1. On a connected Host with settings and operation access, open **Extensions**
   and find **Document extensions**. Paste the file contents into **Document
   package JSON** and choose **Check package**. The Host runs the examples in
   isolation. A passing check grants no access.
2. Choose **Install privately**. Alternatively, **Publish to local catalog**
   makes the version available on this Host only. Choose **Install** separately.
3. Choose **Enable**, then **Allow** for the intended Bot under **Selected text**.
   The Bot still needs project access. Use **Revoke** to remove its grant.
4. In a saved file's source view, select up to 4,096 characters including a
   TODO line. Open **File on disk**, choose the Bot, check **Selected text**
   and enable local extraction and translation. Pick **TODO lines** under
   **Selection extractor**. The Host also translates known error terms.
   **Ask in Main** sends a real Bot request and may incur model costs.
   Stop before sending for an offline package check.

## Transfer, replace and roll back

Use **View source** then **Export package** or transfer the original file.
On a clean Host, compare `sha256sum` with the saved digest and repeat the
installation steps. Grants and enabled state stay on the original Host.
The listed author is self-declared. Only the bundled source identifies a
[shipped reference package](../../apps/server/src/observation/documentReference.ts).

To replace the extractor, keep its ID, set the version to `1.1.0`, append
`{ op: "uppercase" }` to the steps and change the expected result to `TODO FIX`.
Rebuild, check, publish locally and choose **Upgrade**. Choose **Roll back** on
`1.0.0` to restore that release. Either change disables the extension and clears
Bot grants. Enable it and grant access again. Uninstalling also clears grants.
A Host binds each ID and version to immutable bytes. Withdrawing a local
catalog release blocks reinstalling that version on that Host.

## Optional inputs

Keep `selection` first. Append `manualInput` to offer a local text preview,
`observationSummary` to transform file event titles, or both in that order.
Use a new version when changing permissions. Installation requires approval
of the new inputs. The preview accepts up to 4,096 characters and uses no Bot.
Add `navigation: true` alongside `permissions` to offer a per-space entry.

To use a title transform, enable the package, grant the Bot access and select
that installed version when authorizing a file listener. The program receives
only the authorized event title. A blank or oversized title fails the delivery.
The listener keeps recording facts when the Bot loses package access.
Reauthorize the listener after replacing the package or cycling its enabled state.

## SDK v1 limits

The [package](../../packages/observation-core/src/documentPackage.ts) accepts
1–8 test cases and up to 64 KiB of JSON. Use your own dotted lowercase ID.
Avoid the reserved `exodus.*` namespace. The [program](../../packages/observation-core/src/documentProgram.ts)
is data only, with up to 8 KiB and 16 steps drawn from `keepLines`, `replace`,
`stripMarkdownHeadings`, `uppercase` and `lowercase`. The interpreter limits
input and output to 64 KiB each and work to 524,288 units per run.
