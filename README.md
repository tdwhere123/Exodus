<p align="center">
  <img src="./assets/prod/exodus-prod-web-icon-192x192.png" width="80" height="80" alt="Exodus" />
</p>

<h1 align="center">Exodus</h1>

<p align="center">A personal study shared with AI companions.<br />Quiet by default, a complete workbench when you need one.</p>

<p align="center"><strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a></p>

<p align="center"><a href="#quick-start">Quick start</a> · <a href="#life-with-bots">Bots</a> · <a href="#capabilities">Capabilities</a> · <a href="#documentation">Docs</a></p>

> Exodus is in early personal testing. Run it from source or build a desktop installer using the development guide. Official releases are still ahead.

<p align="center">
  <img src="./assets/readme/shared-space.webp" width="100%" alt="Desktop study and mobile everyday conversation" />
</p>

Exodus is made for one person over time. It is neither a disposable chat window nor an IDE that every conversation must fit into. Each Bot has a continuous identity, conversation and local workspace. Read, write, think, manage ongoing work and collaborate at one desk; open files, terminals and Git tools when the task calls for them.

### A shared everyday space

<p align="center">
  <img src="./assets/readme/shared-activity.webp" width="100%" alt="Desktop top-docked contacts island and mobile inbox" />
</p>

Dock contacts at the top or bottom of the desktop; catch up on environment and work updates in the inbox.

### The same space becomes a workbench

<p align="center">
  <img src="./assets/readme/shared-workbench.webp" width="100%" alt="Project architecture Markdown file in focus mode, floating Composer, and mobile Bot directory" />
</p>

Open a real Markdown file in the project workbench, focus on the document, and keep the floating Composer close at hand.

<p align="center"><sub>Actual running desktop web and mobile interfaces in a local demonstration environment (Chinese locale), presented with an impressionist background and decorative device frames.</sub></p>

## Life with Bots

<p align="center">
  <img src="./apps/web/src/assets/avatars/painted/atlas/xi-poster.webp" width="15%" alt="Xi" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/noah-poster.webp" width="15%" alt="Noah" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/mira-poster.webp" width="15%" alt="Mira" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/finn-poster.webp" width="15%" alt="Finn" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/ren-poster.webp" width="15%" alt="Theo" />
</p>

<p align="center">
  <img src="./apps/web/src/assets/avatars/painted/atlas/ada-poster.webp" width="15%" alt="Ada" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/arun-poster.webp" width="15%" alt="Arun" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/clara-poster.webp" width="15%" alt="Clara" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/ellis-poster.webp" width="15%" alt="Ellis" />
  <img src="./apps/web/src/assets/avatars/painted/atlas/nila-poster.webp" width="15%" alt="Nila" />
</p>

Ten new painted companions have distinct faces, ages and styles. Choose from multiple hairstyles, five garment styles per character, independent skin, hair and clothing palettes, and accessories. Pick from visual tiles or upload your own portrait. Onboarding, Bot creation and appearance settings share the same wardrobe.

![The visual wardrobe in the first-Bot onboarding and the Bot creator, including clothing palettes, glasses, earrings and hair accessories](./assets/readme/companions-en.webp)

Portraits express thinking, waiting, attention, idle and rest. Larger movements use authored keyframes. If a movement does not fit the selected hairstyle, garment or accessories, the portrait keeps that appearance and uses a local expression instead. Passive thumbnails remain still; animated portraits respect reduced-motion settings.

## Capabilities

- **Persistent conversations and collaboration:** Keep a continuous `Main` timeline with each Bot, gather Bots in a `Room` with a Coordinator, explore alternatives in same-identity `Fork`s, and delegate execution to isolated `Worker`s.
- **Matters and daily documents:** Follow work across conversations and Bots without creating a Git repository. Documents live in ordinary local folders and open in the workbench or system file manager.
- **Environment, inbox and automatic work:** Collect shared observations from local files, pull requests, issues, webhooks, calendars, mail and news independently of Bots. Authorized `Automation` rules and durable `Workflow`s run in the background, with activity and results available for review. Bots can draft structured workflows and automations in conversation for human confirmation.
- **An on-demand engineering workbench:** Split views, files and documents, terminals, Git/Diff/PR, browser previews and device tools. Project permissions are granted per Bot, with separate Worker execution boundaries.
- **Local-first across devices and machines:** An Effect + SQLite local Host and the Pi agent runtime power Windows, macOS and Linux desktop, web and Capacitor Android clients. Local pairing, SSH and Tailscale are supported. The native Windows desktop build does not require WSL.
- **Made for daily use:** English and Simplified Chinese, local fonts, voice input and read-aloud, Grove / Ember / Ocean / Dark themes and custom themes.

## Quick Start

Run from source using the steps below, or build an installer using the [development runbook](./docs/development.md#desktop-artifacts). For future releases, the native Windows installer will be named `Exodus-<version>-<arch>.exe`, and the independent offline edition bundling the Exodus Linux runtime will be named `Exodus-<version>-wsl2-<arch>.exe`. WSL2 requires an existing WSL2 installation and Linux distribution; Exodus does not install either.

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

Desktop packaging requires platform-specific native toolchains (Rust, C/C++ build tools, `libsecret` headers on Linux, Xcode Command Line Tools on macOS, Visual Studio C++ Build Tools on Windows). See the [development runbook](./docs/development.md#desktop-artifacts) for exact setup commands and [testing & verification](./docs/testing.md) for full serial verification gates.

</details>

## Status & roadmap

- **Now:** Persistent Bots, collaborative conversations, Matters, environment observation, automation, the engineering workbench, and the new painted portraits with wardrobe and state animations. Personal testing is ongoing.
- **Next:** **Alaya** associative long-term memory (stable `SourceRef` identity contracts are already in place), followed by expanded cross-device sync and mobile refinement.

## Documentation

- [Docs index](./docs/README.md)
- [Development runbook](./docs/development.md)
- [Testing & verification](./docs/testing.md)
- [Release checklist](./docs/release.md)
- [Repository instructions](./AGENTS.md)
- [Contributing](./CONTRIBUTING.md)

## License

[MIT](./LICENSE) — see [`NOTICE`](./NOTICE) for attribution and third-party notices.
