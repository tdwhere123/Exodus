# Release

Unified workflow for stable and preview desktop releases. Beta is the product label, not a release channel. Public
releases ship on `stable` (for example `channel=stable` and `version=0.1.0`). Maintainer test cuts use the draft-only
`preview` channel.

## What the workflow does

Workflow: [`.github/workflows/release.yml`](../.github/workflows/release.yml).

Triggers: manual `workflow_dispatch` with `channel=stable` and an explicit `version` on `main`; push tag `v*.*.*` for
a stable release of an explicit commit; manual `channel=preview`, which versions as `X.Y.Z-preview.<date>.<run>` via
[`resolve-preview-release.ts`](../scripts/distribution/release/resolve-preview-release.ts), leaves a draft GitHub
prerelease, attaches no updater manifests, and publishes nothing to npm. Do not publish a preview draft by hand.

Publishing waits for lint, typecheck, and tests. Platform-independent JS (server bundle, web client, Electron main) is
built once in `build_bundle` and handed to every platform job. Desktop builds include macOS `arm64` / `x64` DMG,
Linux `x64` / `arm64` AppImage and `.deb`, and two Windows NSIS editions for each architecture. Native Windows
builds independently of the Linux CLI archive; only the full Windows + WSL2 edition waits for the corresponding archive. Packaged Linux x64 AppImage
(under Xvfb) and macOS arm64 DMG are opened against a seeded database (
[`smoke-desktop-app.ts`](../scripts/distribution/smoke-desktop-app.ts)). The fixture in
`scripts/fixtures/desktop-launch` is an old snapshot on purpose; do not regenerate it on schema changes.

Stable `X.Y.Z` releases are marked latest. Release-note summaries need `OPENAI_API_KEY`; failure falls back to
GitHub's generated notes. Stable releases include `latest*.yml` and `*.blockmap`.

CLI archives (`exodus-<version>-<platform>-<arch>.tar.gz`, `.zip` on Windows) cover five targets: macOS arm64, Linux
x64 and arm64, Windows x64 and arm64. There is no macOS x64 archive (Node SEA is unsupported there). The archive is a
Node single-executable ([`build-cli-archive.ts`](../scripts/distribution/build-cli-archive.ts)). Desktop SSH, the boot
service, `exodus update`, and [`install.sh`](../scripts/distribution/install.sh) /
[`install.ps1`](../scripts/distribution/install.ps1) download and verify it against `SHA256SUMS`. The npm launcher
downloads the same archive; nothing in the product installs from npm. Keep `engines.node` exact. TEMPORARY: Linux
arm64 executables build only on a Linux arm64 host and are injected with postject (
[nodejs/node#67048](https://github.com/nodejs/node/issues/67048)).

After the GitHub Release is published, `@exodus/cli` is published with OIDC trusted publishing (
[`exodus.mjs`](../scripts/npm-launcher/exodus.mjs)). `publish_cli` runs after `release`, never before. Preview
publishes nothing to npm. Signing is optional and auto-detected from secrets.

## Required release credentials

Stable releases require `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY` in addition to the platform credentials below.
The finalize job commits aligned package versions to `main` as the Release App. GitHub Release publication uses the
repository-scoped workflow token.

Optional desktop Google OAuth public client IDs (Actions variables, mapped at the desktop bundle step):
`EXODUS_GMAIL_OAUTH_CLIENT_ID`, `EXODUS_CALENDAR_OAUTH_CLIENT_ID`. Omitting them is
supported.

## Server self-update release invariant

Connected servers update to the client's exact version, not to an npm dist-tag. Self-updating servers download that
version's CLI archive from the GitHub Release; npm-run servers are handed `@exodus/cli@<version>`. Every released
client version must have its archives, then its npm launcher, available before users can receive that client.

1. `release` publishes the GitHub Release with the CLI archives and
   `SHA256SUMS`. Stable releases upload to a draft and publish only after all assets are attached.
2. `publish_cli` publishes `@exodus/cli@<version>` on stable releases. A
   preview stays a draft and publishes no launcher.

Desktop auto-update reads the GitHub Release directly, so a desktop client can see the new version a few minutes
before npm. Publishing a client first would leave **Update server** targeting a package version that does not exist
yet.

## Desktop auto-update notes

- Runtime: [`DesktopUpdates.ts`](../apps/desktop/src/updates/DesktopUpdates.ts).
- Adapter: [`ElectronUpdater.ts`](../apps/desktop/src/electron/ElectronUpdater.ts).
- [`main.ts`](../apps/desktop/src/main.ts) only wires the updater layers.
- Background checks on startup delay + interval. No automatic download or
  install; the UI downloads on first click and restarts on the second.
- Provider: GitHub Releases. Repository slug:
  `EXODUS_DESKTOP_UPDATE_REPOSITORY` (`owner/repo`) if set, else `GITHUB_REPOSITORY`.
- Required assets: platform installers (`.exe`, `.dmg`, `.AppImage`, `.deb`,
  plus macOS `.zip` for Squirrel.Mac), `latest*.yml` on stable, `*.blockmap`. Per-arch mac manifests are merged into one
  `latest-mac.yml`.

### Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`. Unpacked native modules must sit at the matching paths
under `resources/server.asar.unpacked`. Each release has two explicitly named editions:

| Edition                                       | Installer                          | Stable update manifest |
| --------------------------------------------- | ---------------------------------- | ---------------------- |
| Native Windows (default)                      | `Exodus-<version>-<arch>.exe`      | `latest-native.yml`    |
| Windows + WSL2 (bundled Exodus Linux runtime) | `Exodus-<version>-wsl2-<arch>.exe` | `latest.yml`           |

The WSL2 edition installer embeds `resources/wsl-runtime.tar.gz` plus its SHA-256 sidecar, using the exact Linux CLI
archive (`exodus-<version>-linux-<arch>.tar.gz`) passed as `--wsl-runtime`. WSL extracts it into
`~/.exodus-release/wsl-cli-runtime/sha256-<archive-digest>`. The native installer omits both resources.
Both preserve installed settings and data, and fresh installations use native Windows by default. The full
edition can opt into an already configured WSL2 distribution in Settings; Exodus does not install WSL or an OS
distribution. There is no implicit runtime download.

The two updater manifests are separate for each edition, merge only their own architectures, and are not user
visible release tracks. Old full packages retain the original `latest.yml` feed under the same application
identity. New packages choose the correct feed from packaged metadata, not from the current backend, and
reject wrong-edition or wrong-architecture update offers. Changing editions requires explicitly installing
the intended installer; changing backend remains a separate explicit configuration step.

For the installed WSL2 witness, use a disposable Windows account and a WSL2 distro named `ExodusFixture-…`. Run
[`verify-installed-wsl-backend.ps1`](../.github/scripts/verify-installed-wsl-backend.ps1) against the installed
directory and the independently recorded archive digest.
[`installed-windows-wsl-journey.yml`](../.github/workflows/installed-windows-wsl-journey.yml) automates that witness.
Missing receipts fail as `NOT_VERIFIED`.

Protected local Pi support is owned by [`pins.json`](../pins.json). Windows and Linux ARM64 installers can connect to
a supported Host; protected local Pi is not supported there.

The builder rejects a Windows package when `server.asar` is absent, an unpacked ASAR member is missing, a
`--wsl-runtime` build omits the archive or sidecar, a native build unexpectedly contains them, the edition/version
metadata does not match the artifact, the Windows resource monitor is absent, or the unpacked app contains more
than 80 files. The native Windows verifier checks the full edition's archive against the SHA-256 recorded from the
original release CLI archive. Cross-architecture Windows builds skip executing the target Electron binary; a
same-architecture build for each release target must run the primary native-load probe.

## 0) npm OIDC trusted publishing setup (CLI)

`build_bundle` builds `exodus.tgz` with [`build-npm-launcher.ts`](../scripts/distribution/build-npm-launcher.ts).
After the GitHub Release, `publish_cli` downloads that artifact by ID and runs `npm publish --provenance`. That is the
only package published per release.

1. Confirm the npm org owns `@exodus/cli`.
2. Configure a Trusted Publisher: GitHub Actions, this repository, workflow
   `.github/workflows/release.yml`.
3. Allow trusted publishing on the package.
4. Push tag `vX.Y.Z`; the workflow publishes the GitHub Release, then the
   launcher with dist-tag `latest`.
5. Preview runs stay drafts and do not publish to npm.

## 1) Release validation and unsigned builds

There is no dry-run tag path. Pushing any `v*.*.*` tag is a real stable-channel GitHub Release. To exercise the
pipeline without publishing to end users, dispatch `channel=preview`. Manual `channel=stable` requires an explicit
`version`. Omitting signing secrets only makes artifacts unsigned; it does not prevent publication.

## 2) Apple signing + notarization setup (macOS)

Secrets: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`,
`MACOS_PROVISIONING_PROFILE` (base64-encoded profile with Associated Domains). Variable: `APPLE_TEAM_ID`.

Create App ID `com.exodus.exodus` with Associated Domains, a Developer ID Application certificate, and a matching
profile. Store the base64 `.p12` as `CSC_LINK`, its password as `CSC_KEY_PASSWORD`, the profile as
`MACOS_PROVISIONING_PROFILE`, and the 10-character team ID as `APPLE_TEAM_ID`. Store the App Store Connect API `.p8`
as `APPLE_API_KEY` plus key and issuer IDs. Confirm signed/notarized artifacts contain
`com.apple.developer.associated-domains`. The packager adds each entitlement only when the profile grants it.
`keychain-access-groups` (`<TEAM_ID>.com.exodus.exodus.webauthn`) enables Touch ID passkeys.

## 3) Azure Trusted Signing setup (Windows)

Secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`,
`AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`,
`AZURE_TRUSTED_SIGNING_PUBLISHER_NAME`. Create a Trusted Signing account and certificate profile, an Entra app
registration with Trusted Signing permissions, and a client secret. Confirm the Windows installer is signed.

## 4) Ongoing release checklist

1. Verify `main` passes CI and local verification gates.
2. Dispatch the Release workflow on `main` with `channel=stable` and the target
   `version` (or push tag `vX.Y.Z`).
3. Verify preflight, quality checks, `build_bundle`, all platform builds, and
   that `publish_cli` publishes the exact version after the release job.
4. Smoke test downloaded artifacts.

## 5) Troubleshooting

- macOS unsigned when expected signed: check Apple secrets plus `APPLE_TEAM_ID`,
  and that the profile belongs to `APPLE_TEAM_ID.com.exodus.exodus` with Associated Domains.
- Windows unsigned when expected signed: check all Azure ATS and auth secrets.
- Signing error: retry with secrets removed to confirm the unsigned path, then
  re-check certificate/profile names and tenant/client credentials.

### Recover the saved version of a managed document

A package whose file manifest or checksums are invalid must not be installed. When an older archive is consistent
internally but lacks a managed document:

```sh
exodus backup recover-document --archive old.exodus-backup.tar.gz
exodus backup recover-document --archive old.exodus-backup.tar.gz --document DOCUMENT_ID --digest SHA256
```

The first lists managed document IDs and captured SHA-256 revisions. The second writes that revision to standard
output. Neither edits the live profile.

### Frozen runtime dependencies

The three manifest-only roots under `scripts/distribution/runtime/` (server, desktop and merged) are derived from the actual bundle external dependency selectors. They are recorded in the source pnpm lock; `vp run check:runtime-imports` verifies the generated manifests. For a release, native pnpm deploy creates a standalone production closure from that frozen root lock before application files are copied. The server/CLI use physical hoisted packages; desktop uses the isolated layout. Both verify the derived resolution subset, installed root identities, target-platform keyring binary and unchanged lock after frozen readback. The staged application uses the explicit pinned Electron version, not a new dev dependency install. Release Smoke exercises all three real deployment paths without publishing an installer; platform-specific build and installed-device checks remain separate.
