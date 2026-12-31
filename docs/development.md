# Development

## First checkout

Exodus uses [Vite+](https://viteplus.dev/guide/). Install its global `vp` command ( `curl -fsSL https://vite.plus | bash`; on
Windows PowerShell, `irm https://vite.plus/ps1 | iex`). `vp` provides the Node version pinned in `package.json` (Node 26.13.1).
The package manager is pnpm 12.14.0 ( `pins.json`).

On Windows, clone with Git's long-path support enabled. Bundled reference repositories under `.repos/` can otherwise fail with
`Filename too long`:

```powershell
git clone -c core.longpaths=true https://github.com/tdwhere123/Exodus.git
```

From the repository root:

```sh
vp i
vp run dev
```

Open the pairing URL printed by the dev runner. The bare origin does not authenticate a new browser.

## Choosing a dev process

Use `vp run dev` for server and web, or `vp run dev:desktop` for Electron. `dev:server` and `dev:web` start those processes
separately. Flags go directly after the task name without `--`, for example `vp run dev --home-dir /tmp/exodus-dev`. The extra
`--` in `vp run dev -- --home-dir...` forwards flags past `dev-runner` to Vite. Add `--browser` to open a browser automatically.

To stop a worktree's dev stack when its thread settles, import the **Dev** action from `exodus.json`. Its `stopOnSettle` option
stops the terminal and child processes. Running `vp run dev` through an agent's shell tool does not attach it to this lifecycle.

### State and ports

Linked worktrees default to their own `.exodus/userdata`, even when `EXODUS_HOME` is set. Any other checkout uses `EXODUS_HOME`
when set, otherwise `~/.exodus-release/dev`, with default ports (web `6877`, server `14877` ). Checkouts on
`~/.exodus-release/dev` share one database and only one of their servers can run at a time. An explicit `--home-dir` wins. It and
`EXODUS_HOME` store state in `<home>/userdata`.

Exodus never reads, writes, or auto-seeds from live agent directories (`~/.t3`, `~/.pi`, `~/.codex`, `~/.claude`). A fresh dev
home starts empty. To copy a pruned snapshot, run `vp run migrate-dev-db --base-dir <clone>/.exodus` with dev stopped, then
`vp run dev --home-dir <clone>/.exodus`. Never point a dev server at live `~/.exodus-release/userdata` or those protected
directories.

The first start builds the native resource monitor with Cargo when `native/resource-monitor/target` has no binary. Without Rust,
dev starts with a warning and no process telemetry (`vp run build:resource-monitor`). Read ports from the `[dev-runner]` output.
Occupied ports can shift worktree preferences; `EXODUS_PORT_OFFSET` or `EXODUS_DEV_INSTANCE` select another.

### Replay provider

The legacy ACP `Replay (dev)` driver is retired. Pi is the sole built-in provider runtime. The scenario harness
(`scripts/scenarios/start-app.ts`) configures the real `pi` driver to launch a local Pi RPC replay CLI (
`scripts/scenarios/pi-replay-server.ts`).

### Profiling and sharing

`vp run profile:startup` captures the first 20 seconds of inherited Node processes under `.exodus/startup-profiles/<timestamp>`.
Neither the Vite ready message nor the HTTP listener proves a browser has rendered the app. `vp run dev --share` publishes the web
port over the machine's tailnet. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset. The web entry must dynamically import the app
([`bootstrap.ts`](../apps/web/src/bootstrap.ts)). Keep `node_modules` excluded from the Rolldown watcher. Startup routes are
pre-bundled in [`warmBundledDev.ts`](../apps/web/vite/warmBundledDev.ts). `vp run dev --share --built` serves `apps/web/dist` with
no HMR.

#### Reusable dev credential

Use this only on a hostname where you trust every service. Browsers send cookies to all ports on that hostname. Generate one fixed
value (`openssl rand -hex 32`) and put it in the main checkout's gitignored `.env`:

```dotenv
EXODUS_DEV_AUTH_TOKEN=<the value generated above>
```

The `exodus.json` Setup Worktree action links that file into each worktree. Do not generate a new value at startup. Desktop and
non-dev servers ignore it. See [environment authentication](./architecture.md#environment-authentication).

## Checks

`vp run check:changed` runs CI's fast checks for your branch's changes: format and lint of the changed files, `knip:check` when
code or a manifest changes, typecheck of affected packages and their dependents, and the test files beside the changed files. It
also runs the agent context budget when the server is affected, and React Compiler coverage for changed web files. It maps files
to packages with [ci-changes.cjs](../.github/scripts/ci-changes.cjs) and compares against the closest merge base with any remote's
`main`. A local pass does not promise a green CI run. See [testing](./testing.md).

```sh
vp test run <files>
vp lint <files>
vp run --filter <package> typecheck
```

Typecheck `@exodus/server` with `vp run --filter @exodus/server typecheck`. In `apps/web`, a test that renders React or touches
the DOM is named `*.browser.test.{ts,tsx}` and must be run from `apps/web` with `--project browser`. There is no jsdom. TypeScript
workspaces typecheck with `effect-tsgo tsrs --noEmit`. On Windows open the workspace through WSL. See
[ci.yml](../.github/workflows/ci.yml). The bounded Windows native core is part of CI for affected changes; the [manual Windows lane](../.github/workflows/windows-tests.yml) provides additional diagnostics, not installed-package acceptance.

### Remote build offload

The local WSL2 host (~11 GiB RAM) is for reading, editing, Git, and lightweight checks.
Use `colab-build status` to check whether the ~50 GiB RAM / 8 vCPU buildbox is active before
moving heavy builds, full typecheck/lint/Knip, and multi-worker tests off the local host.
If unavailable, run heavy local checks serially (`--maxWorkers 2`).

- Only the coordinating agent or user runs `colab-build up`, `bootstrap`, or `down`, and
  syncs the canonical `/content/work/Exodus` mirror with `colab-build run -- <cmd>` or
  `colab-build exec -- <cmd>`.
- Subagents edit locally by default, leaving heavy verification to the coordinator. With
  explicit remote-check authorization, create an isolated workspace with
  `colab-build run --name exodus-<slice> -- ...`, link offline dependencies with
  `colab-build ensure-deps exodus-<slice>`, and remove it before handoff with
  `colab-build cleanup exodus-<slice>`. Never modify the canonical integration mirror.
- Use Colab only for interactive development (no anti-idle loops); stop it via
  `colab-build down` when idle. Never sync `.env*` or host state (`~/.t3`, `~/.pi`, etc.).
  Electron GUI, packaging, and AppArmor checks require native desktop hosts/CI;
  mark these `NOT_VERIFIED` until run on the appropriate surface.

### Unused code

`vp run knip:check` checks unused files, dependencies, and runtime exports. Exported types, Effect schemas, and `@public`
constructors are allowed without consumers. Knip ignores unused exports in
`apps/web/src/ui/{primitives,overlays,layout,surfaces}/*.tsx`. Exceptions belong in [knip.jsonc](../knip.jsonc).

## Desktop artifacts

Local artifact builds are unsigned by default and write to `release/`:

```sh
vp run dist:desktop:dmg
vp run dist:desktop:linux
vp run dist:desktop:win
```

`dist:desktop:linux` targets x64. For a native Linux ARM64 build:

```sh
vp run dist:desktop:artifact --platform linux --target AppImage --arch arm64
```

DMGs default to the host architecture. Use `--arch` to choose another target and `--keep-stage` to retain packaging files. Native
macOS, Windows, and Linux x64/ARM64 artifact builds generate server bytecode with the packaged Electron executable after ASAR
creation and before signing. Other cross builds skip generation. Electron's Node 24 cache has no read-only option; the backend
links prepared files into its writable cache. Missing entries compile from the shipped JavaScript.

### Linux AppImage prerequisites

Build on Linux because the browser-secret helper links against the host's libsecret. Install C/C++ build tools, libsecret
development headers, pkg-config, and ImageMagick. Bytecode preparation also needs GTK, NSS, ALSA, and GBM. Install Rust 1.95 or
newer through [rustup](https://rust-lang.org/install), using the stable toolchain as release CI does. The ELF check uses
`readelf`.

Ubuntu 24.04 and Debian 13:

```sh
sudo apt-get update
sudo apt-get install build-essential libsecret-1-dev pkg-config imagemagick libgtk-3-0t64 libnss3 libasound2t64 libgbm1
```

On Ubuntu 22.04 and Debian 12, use `libgtk-3-0` and `libasound2` instead of the `t64` packages.

Fedora:

```sh
sudo dnf install gcc gcc-c++ make libsecret-devel pkgconf-pkg-config ImageMagick gtk3 nss alsa-lib mesa-libgbm
```

Arch Linux:

```sh
sudo pacman -S base-devel libsecret pkgconf imagemagick gtk3 nss alsa-lib mesa
```

The C toolchain, pkg-config, and libsecret headers are also needed for Linux desktop development.

### macOS DMG prerequisites

Install the Xcode Command Line Tools (`xcode-select --install`) and Rust. For a cross-architecture or universal build:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
```

### Windows installer prerequisites

Install Rust, Python 3, and Visual Studio Build Tools with **Desktop development with C++**. Include the Windows SDK and the MSVC
build tools and Spectre-mitigated libraries for the target architecture:

```powershell
rustup target add x86_64-pc-windows-msvc
# For an ARM64 installer:
rustup target add aarch64-pc-windows-msvc
```

NSIS is downloaded by electron-builder. WSL support needs the Linux CLI archive passed as `--wsl-runtime`; see
[Windows payload topology](./release.md#windows-payload-topology-and-update-validation). Add `--signed` after configuring
credentials in the [release runbook](./release.md). macOS passkeys need a signed, provisioned app.

## Dev container

`.devcontainer/` matches CI (Ubuntu 24.04, Node 26, pnpm, Rust, `vp`). Open the pairing URL through forwarded port 6877; the bare
origin is useless without the token. In browser Codespaces, pass a rejected origin via `EXODUS_DEV_ALLOWED_ORIGINS`. `EXODUS_HOME`
points at gitignored `.exodus`. Out of scope: windowed Electron, native mobile builds, and `vp run dev --share`.

## Third-party licenses

The web build emits `third-party-licenses.json` beside `index.html`. The generator omits `@exodus/*` and fails when a package has
no distributable license. Templates live under `third-party-licenses/spdx/` (`vp run licenses:sync`).
[`third-party-licenses.config.json`](../third-party-licenses.config.json) holds `customNotices` and `packageOverrides`.
`agent-device` / `expo-device-hub` versions come from the
[installer pins](../apps/server/src/workspace/device/service/deviceToolVersions.json).

## Observability

Pretty logs go to stdout. Completed spans go to `server.trace.ndjson` under the home's `userdata/logs/` (linked worktree:
`.exodus/userdata/logs/`). The local trace file is always on; OTLP export is opt-in.

Wiring: [`Observability.ts`](../apps/server/src/host/diagnostics/tracing/Observability.ts),
[`DesktopObservability.ts`](../apps/desktop/src/app/DesktopObservability.ts),
[`Metrics.ts`](../apps/server/src/platform/observability/Metrics.ts),
[`EventLoopMonitor.ts`](../apps/server/src/host/diagnostics/metrics/EventLoopMonitor.ts).

```bash
exodus trace summary --since 30m --limit 40
```

Optional OTLP (local Grafana LGTM on `:4318`):

```bash
export EXODUS_OTLP_TRACES_URL=http://localhost:4318/v1/traces
export EXODUS_OTLP_METRICS_URL=http://localhost:4318/v1/metrics
export EXODUS_OTLP_LOGS_URL=http://localhost:4318/v1/logs
```

Launch `vp run dev` or the desktop app from that same shell. `EXODUS_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED` turn off OTLP
export; local traces and stdout stay. Restart after changing env.
