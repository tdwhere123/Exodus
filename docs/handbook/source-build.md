# Exact-source DSH artifacts

The supported baseline is **Linux x64/glibc**, Node `>=24.9.0` with its
Node-API headers, GCC (`/usr/bin/gcc`), and bubblewrap. Exodus keeps
`pnpm@12.3.4`; the isolated upstream build uses the separately integrity-pinned
`pnpm@11.28.5`. No DSH package is resolved from the registry.

## Clean checkout

Run these from the Exodus checkout, in order (no application credentials):

```sh
node scripts/acquire-dsh.mjs
node scripts/build-dsh.ts contracts
node scripts/build-dsh.ts bundle
node scripts/build-dsh.ts pack
node scripts/install-source-artifacts.mjs
node scripts/install-dependencies.mjs
node scripts/acquire-browser.mjs
pnpm build
pnpm check
```

`acquire-dsh.mjs /path/to/read-only/deepseek-harness` optionally uses
`git archive` from an existing repository at the same pinned commit. Without
that argument it fetches the exact public commit. Neither route uses its
working-tree files or writes to that checkout. Source, toolchain, dependencies,
tarballs and browsers live in ignored `.cache/` directories. Product build and
runtime do not read `.do-it/`, a sibling checkout, or another worktree.

Acquisition may access public registries/downloads with a synthetic HOME and
cleared environment. Dependency lifecycle scripts are disabled. Browser
acquisition uses the exact Playwright package's Chromium revision. Native
builds and runtime probes are network/PID/HOME confined and run the same
owned-loopback positive and host TCP/UDS negative canaries as tests.

## Build and artifact ownership

- The source commit and upstream installer integrity are in `pins.json`.
- `contracts` runs the upstream host-addon-only target, source Typert generation,
  and ordinary Host/Client referenced-project compilation, serialized. The Host
  compiler heap is capped at 4096 MiB; no aggregate test programs are compiled.
- `bundle` uses the upstream tsdown configuration in batches of at most four
  selected packages, with two native worker threads. `native-roster.json`, the
  native Host package's dependencies and native Remote assembly determine the
  closure. There is no desktop bundle, mobile build or release build.
- The production web index uses upstream Vite configuration and `AppWebEntry`.
  Only the independent worker-preview entry/emitter is omitted. The output is
  the normal `@deepseek-ai/dsh-web-frontend/dist` distribution, not a source-import
  runtime or a replacement Client.
- Build paths inside the sandbox are fixed at `/build`, so generated module
  identities/source maps do not depend on a developer's absolute checkout path.
- `pack` uses ordinary pnpm package exports/files. Lifecycle hooks are disabled:
  full-platform release prepack checks are deliberately not claimed. Only the
  required Linux/glibc flock addon is built; Landlock/musl/other-platform binaries
  and their runtime behavior remain **NOT_VERIFIED**.
- `source-artifacts.json` pins all 145 tarball hashes (including native request retry). Installation verifies them,
  copies them to `.cache/dsh-artifacts`, and the checked-in workspace overrides
  prevent source/registry DSH mixing. `pnpm check:source-artifacts` checks cached
  hashes and the lockfile's family resolutions.

`--record` is only for deliberately reviewed hash changes to the names, versions
and filenames already in the trusted `source-artifacts.json`. It never reads
build-produced package/selection metadata and never waives path/link checks.
Adding/changing package identities requires an explicit reviewed manifest change.
Routine installation fails closed on changed bytes.

## Acquisition/build ownership and recovery

- `.cache/dsh-acquisition/` owns the verified pnpm archive and extracted installer,
  pinned source/config/hooks, installed dependencies, store, Git cache and synthetic
  acquisition HOME. **None of it is mounted in a build at any alias.** Every
  acquisition re-verifies the cached archive and re-extracts the installer; it does
  not trust an executable's existence or mutable integrity metadata. Legacy
  `.cache/dsh-build` inputs are never migrated into this private acquisition tree.
- After successful installation, acquisition publishes independent file copies to
  `.cache/dsh-build/upstream`, breaking pnpm store hardlinks. It replaces the whole
  disposable build tree through a fresh sibling snapshot, rather than copying into
  a previous guest-created destination. Reacquisition reuses only private caches
  and resets all build-generated files/configuration, including failed-build state.
- Each build gets a fresh temporary launcher/manifest snapshot and HOME. Only the
  disposable work tree is mounted at `/build`; there is no host-path alias of it
  and no reused `stage/` destination. Guest-modified scripts, symlinks and HOME
  files never become the next parent process's launch/acquisition inputs.
- Acquisition, build and artifact ingestion share an atomic lease outside both
  build mounts. Graceful SIGINT/SIGTERM waits for build namespace teardown before
  releasing it. A forcibly killed parent may leave
  `.cache/dsh-source-operation.lock/owner.json`: subsequent operations refuse to
  run. Inspect the recorded owner and confirm its build has terminated before
  explicitly removing that lease and reacquiring. Do not remove a live lease.
- Artifact ingestion accepts only paths named by checked-in pins. Under the lease,
  it rejects symlinked directories, symlink/hardlink/nonregular files and path
  traversal before reading data. It verifies the **entire** batch in a private
  staging directory before publishing the accepted cache; failed verification
  leaves existing accepted artifacts untouched. It does not read
  `selected-packages.json` or writable upstream `package.json` on the host.

`pnpm check:source-cache-boundary` runs the real acquisition/build launchers with
small synthetic installer/hook fixtures. A legacy full-cache RW counterfactual
produces only a synthetic outside sentinel, including when the installer itself
is freshly extracted; the corrected path prevents it after failure/interruption,
rejects stale leases, and ignores planted next-launch destination symlinks.
This proves ownership and re-entry isolation, **not** pnpm's implementation.
Artifact regressions cover link/traversal denial (also with `--record` semantics),
untrusted metadata and batch verification before publication. Real supported acquisition and
native/Host/Client compilation separately exercise actual pnpm and DSH code.

## Verification outputs

`pnpm build` typechecks separate Host and Client programs, then compiles Exodus's
native Loader entries under confinement. It collects only
`packages/native-client/lib/` back into the checkout. Collection validates regular
files into a fresh tree and replaces the previous output instead of merge-copying
through old destination links. Linked ancestors, symlinks, hardlinks and special
files are rejected before accepted output changes; publication failure restores
prior output (a failed restore retains `.client-artifacts-*/previous` for recovery).
DSH imports use compiled package exports; no runtime imports point at DSH `./src`.

`EXODUS_KEEP_ISOLATION_EVIDENCE=1 pnpm test` retains the sandbox printed by the
browser test. Its `evidence/` contains `native-slot.png`, rendered HTML, and
native message/session/event identities plus denial/provider-call counts.
These generated files are local evidence, not product inputs.

## Exodus installer compatibility note

With pnpm 12.3.4, `--frozen-lockfile` rejects root `file:` overrides because it
compares their raw paths against importer-relative local-tarball specifiers.
The synthetic-HOME installer uses ordinary normalization with lifecycle scripts
still disabled, then requires the lockfile to remain **byte-identical**. A change
fails installation acceptance; it is not automatically blessed or re-recorded.
Upstream acquisition still uses its own frozen source lockfile.
