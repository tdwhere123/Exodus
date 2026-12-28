<p align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="./apps/web/src/assets/paintings/moonlight.webp"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="./apps/web/src/assets/paintings/lake.webp"
    />
    <img
      src="./apps/web/src/assets/paintings/lake.webp"
      width="100%"
      alt="Exodus"
    />
  </picture>
</p>

<p align="center">
  <img
    src="./assets/prod/exodus-prod-web-icon-192x192.png"
    width="64"
    height="64"
    alt="Exodus icon"
  />
</p>

<h1 align="center">Exodus</h1>

<p align="center">
  A quiet, local-first personal study shared with persistent Bots —<br />
  expanding into a precision workbench whenever the work calls for it.
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#why-exodus">Philosophy</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#workspace-layout">Workspace</a> ·
  <a href="#documentation">Docs</a>
</p>

> **Pre-release preview** — Exodus is currently under active personal testing and refinement. You can run it from source today; packaged desktop and mobile releases will follow once testing settles.

<p align="center">
  <picture>
    <source
      media="(prefers-color-scheme: dark)"
      srcset="./assets/readme/showcase-en-dark.webp"
    />
    <source
      media="(prefers-color-scheme: light)"
      srcset="./assets/readme/showcase-en-light.webp"
    />
    <img
      src="./assets/readme/showcase-en-light.webp"
      width="100%"
      alt="Exodus desktop and mobile workspace"
    />
  </picture>
</p>

---

## Why Exodus

Most AI tools force you to choose between disposable chat windows and heavyweight coding IDEs. Exodus is built for one person living and working alongside a small circle of long-term **Bots**.

In everyday use it stays calm and unadorned — a place to read, think, write, and keep track of ongoing work. When a task calls for code, files, terminals, or remote machines, the same desk unfolds into a full engineering workbench without switching apps or polluting ordinary conversation with repository ceremony.

<p align="center">
  <img src="./apps/web/src/assets/avatars/young/xi-half-body.webp" height="108" alt="Xi" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/middle/ada-half-body.webp" height="108" alt="Ada" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/young/mira-half-body.webp" height="108" alt="Mira" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/young/finn-half-body.webp" height="108" alt="Finn" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/senior/lan-half-body.webp" height="108" alt="Lan" />&nbsp;&nbsp;
  <img src="./apps/web/src/assets/avatars/senior/hugo-half-body.webp" height="108" alt="Hugo" />
</p>

<p align="center">
  <sub>Twelve animated neighbor portraits with customizable outfits, hair & skin tones, and accessories — or upload your own. Ephemeral Workers handle background tasks separately.</sub>
</p>

## Capabilities

- **Persistent Bots & multi-surface collaboration:** Keep a continuous direct timeline (`Main`) with each Bot, gather multiple Bots in a shared `Room` led by a Coordinator, branch explorations cleanly with same-identity `Fork`s, and delegate background execution to isolated `Worker`s.
- **Matters & daily documents:** Track ongoing work across conversations and Bots without creating a Git repository. Draft and organize ordinary documents in each Bot's local folder, ready to open in the workbench or your system file manager.
- **On-demand engineering workbench:** Grant per-Bot project access (`read-only` or `read-write`) only when needed. Open recursive split panes, floating views, terminals, Git/Diff/PR reviews, browser previews, and device tools right beside the conversation.
- **Shared observation, Automation & Workflows:** Observe local file changes, pull requests, issues, webhooks, calendars, mail, and news in a Bot-independent fact layer. Run controlled `Automation` rules and durable `Workflow`s in the background without interrupting your main timeline.
- **One local host across devices & machines:** Powered by an Effect + SQLite backend and the **Pi** agent runtime, serving the Electron desktop app (Windows, macOS, Linux), web client, and Capacitor Android app — with SSH/Tailscale remote execution and host-level resource coordination.
- **Crafted for daily use:** Bilingual UI (English and Simplified Chinese), offline typography, voice input, and named surface themes (`Grove`, `Ember`, `Ocean`, and neutral dark).

## Quick Start

### Prerequisites

Exodus uses [Vite+](https://viteplus.dev/guide/) (`vp`), which automatically provides the pinned Node runtime (`26.13.1`, defined in [`pins.json`](./pins.json)) and package manager (`pnpm 12.14.0`). No separate Node installation is required.

Install `vp`:

```sh
# macOS / Linux / WSL
curl -fsSL https://vite.plus | bash
```

```powershell
# Windows (PowerShell)
irm https://vite.plus/ps1 | iex
```

> **Optional:** [Rust](https://rust-lang.org/install) is used to build the native host resource monitor (`native/resource-monitor`) on first start. Local development still starts without Rust (with process telemetry disabled).

### 1. Clone and install

```sh
git clone https://github.com/tdwhere123/Exodus.git
cd Exodus
vp i
```

On Windows, enable Git long-path support when cloning:

```powershell
git clone -c core.longpaths=true https://github.com/tdwhere123/Exodus.git
```

### 2. Start the local workspace

```sh
vp run dev
```

This starts the local backend and web client together. **Open the pairing URL printed in the terminal** — opening the bare `localhost` origin directly will not authenticate a new browser session.

### 3. Configure a model provider

Inside the app, open **Settings → Models** to connect your preferred model provider (Exodus runs on the **Pi** runtime, supporting multiple providers and API keys) and start talking with your first Bot.

### Common dev targets

```sh
vp run dev             # local server + web client
vp run dev:desktop     # Electron desktop app
vp run dev:server      # local backend only
vp run dev:web         # web client only
vp run dev --share     # publish over Tailscale with a pairing URL for remote or mobile testing
```

### Local state isolation

All runtime state is stored locally and self-contained:

- Standard checkouts use `~/.exodus-release/dev` by default (ports `6877` for web, `14877` for server).
- Linked Git worktrees automatically isolate their state under `.exodus/userdata`.
- Pass `--home-dir <path>` (e.g. `vp run dev --home-dir /tmp/exodus-dev`) or set `EXODUS_HOME` to run against a custom directory.

## Workspace layout

| Path                                            | Responsibility                                                                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `apps/server`                                   | Effect-based local backend, SQLite state, Pi orchestration, Persona storage, HTTP/WS/MCP/CLI servers |
| `apps/web`                                      | React 19 + Vite + TanStack Router web UI, desktop renderer, and Capacitor Android client             |
| `apps/desktop`                                  | Electron desktop host, packaging resources, native helpers, auto-updater                             |
| `packages/contracts`                            | Wire schemas and Effect/Schema domain contracts                                                      |
| `packages/client-runtime`                       | Sole client projection, connection supervision, and RPC command runtime                              |
| `packages/shared`                               | Shared domain primitives, release helpers, and runtime guards                                        |
| `packages/providers/*`                          | Provider core, Pi runtime integration, and test replay harness                                       |
| `packages/connectors/*`                         | Environment connectors (`calendar`, `issue`, `mail`, `news`, `pull-request`, `webhook`)              |
| `packages/observation-core`, `preview-core`     | Shared observation engine and browser preview primitives                                             |
| `packages/source-control/*`, `issue-trackers/*` | Git hosting (GitHub, GitLab, Bitbucket, Forgejo, Azure DevOps) and issue tracker integrations        |
| `packages/ssh`, `tailscale`, `secret-providers` | Remote host execution, tailnet transport, and external secret providers                              |
| `native/*`                                      | Native helpers (`resource-monitor`, `apple-speech`, Linux window capture, `browser-secret`, VT)      |
| `scripts/distribution`                          | Desktop installers (`.exe`, `.dmg`, `.AppImage`) and release packaging tools                         |

## Building & verification

### Verification

```sh
vp run typecheck              # typecheck workspace packages
pnpm check:changed            # fast changed-file gate (format, lint, knip, structure, typecheck, affected tests)
vp test run <test-files>      # targeted test iteration
```

### Packaging

```sh
pnpm dist:desktop:win:x64                  # Windows NSIS installer (x64)
pnpm dist:desktop:dmg:arm64                # macOS DMG (Apple Silicon; use dist:desktop:dmg for host arch)
pnpm dist:desktop:linux                    # Linux AppImage (x64)
pnpm --filter @exodus/web cap:sync:android # Build mobile web bundle and sync Capacitor Android
```

<details>
<summary>Platform build prerequisites and full verification gates</summary>

Desktop packaging requires platform-specific native toolchains (Rust, C/C++ build tools, `libsecret` headers on Linux, Xcode Command Line Tools on macOS, Visual Studio C++ Build Tools on Windows). See the [development runbook](./docs/operations/development.md#desktop-artifacts) for exact setup commands and the [Exodus handbook](./docs/handbook/README.md) for full serial verification gates.

</details>

## Status & roadmap

- **Now (Phase 1 — active testing):** Persistent Bots, `Main` / `Room` / `Fork` / `Worker`, Matters, Space workbench, shared observation & `Automation`, multi-host SSH/Tailscale execution, voice, and desktop/web polish.
- **Next:** **Alaya** associative long-term memory (stable `SourceRef` identity contracts are already in place), followed by expanded cross-device sync and mobile refinement.

## Documentation

- [Docs index](./docs/README.md)
- [Development runbook](./docs/operations/development.md)
- [Exodus handbook](./docs/handbook/README.md)
- [Release checklist](./docs/operations/release.md)
- [Repository instructions](./AGENTS.md)
- [Contributing](./CONTRIBUTING.md)

## License

[MIT](./LICENSE) — see [`NOTICE`](./NOTICE) for attribution and third-party notices.
