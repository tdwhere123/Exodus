<p align="center">
  <img
    src="./assets/prod/exodus-prod-web-icon-192x192.png"
    width="80"
    height="80"
    alt="Exodus"
  />
</p>

<h1 align="center">Exodus</h1>

<p align="center">
  A single-user, local-first personal agent and collaborative environment.
</p>

Exodus is a local-first workspace where one human maintains long-term
relationships with persistent **Bots** across a continuous direct timeline
(`Main`), multi-Bot chat rooms (`Room`), background `Worker`s, and
same-identity `Fork`s. Coding is a first-class capability on demand rather than
a mandatory IDE workflow for ordinary conversation.

Built on a one-time snapshot fork of T3 Code (upstream is not tracked; see
[`NOTICE`](./NOTICE) and [`docs/handbook/fork-baseline.md`](./docs/handbook/fork-baseline.md))
with **Pi** as the sole agent runtime (`pins.json`) and isolated local state
under `~/.exodus-release`. A Windows WSL backend uses the selected Linux distribution’s home, not the Windows user profile.

## Highlights

- **Persistent Bots & multi-surface collaboration:** direct timelines (`Main`),
  shared multi-Bot `Room`s, isolated background `Worker`s, and same-identity
  `Fork`s backed by SQLite + `EffectOutbox`.
- **On-demand coding & workspace tooling:** project grants, terminals, Git/VCS
  review and PR workflows, browser preview, and device tools enabled only when a
  conversation or project grants them.
- **Verified Persona & local isolation:** content-addressed Persona storage with
  handle-relative filesystem isolation on Linux and Windows, and strict
  separation from `~/.t3`, `~/.pi`, `~/.codex`, and `~/.claude`.
- **Single local host across clients:** Electron desktop app (Windows, macOS,
  Linux), browser web client, and Expo mobile client backed by one local server
  and unified `client-runtime` projections.

## Workspace layout

| Path                      | Responsibility                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `apps/server`             | Effect-based local backend, SQLite state, Pi runtime orchestration, Persona storage, HTTP/WS/MCP/CLI transports |
| `apps/web`                | React 19 + Vite + TanStack Router web UI and shared desktop renderer                                            |
| `apps/desktop`            | Electron desktop host, packaging resources, native helpers, auto-updater                                        |
| `apps/mobile`             | Expo native iOS / Android client                                                                                |
| `packages/contracts`      | Wire schemas and Effect/Schema domain contracts                                                                 |
| `packages/client-runtime` | Sole client projection and RPC command runtime                                                                  |
| `packages/shared`         | Shared domain primitives, release helpers, and runtime guards                                                   |
| `packages/providers/pi`   | Pi runtime integration and permission/transport guards                                                          |
| `packages/connectors/*`   | External untrusted connectors (issues, pull requests, webhooks)                                                 |
| `scripts/distribution`    | Desktop installers (`.exe`, `.dmg`, `.AppImage`, `.deb`) and CLI archive builders                               |

## Prerequisites

Exact pinned versions live in [`pins.json`](./pins.json) and
[`package.json`](./package.json) (Node `26.13.1`, pnpm `12.14.0`, and Vite+
`vp`).

## Local development

From the repository root:

```sh
vp i
vp run dev
```

Targeted dev targets:

```sh
vp run dev:server   # local backend only
vp run dev:web      # web client + backend
vp run dev:desktop  # Electron desktop app
```

## Building desktop installers

```sh
pnpm dist:desktop:win:x64     # Windows NSIS installer (x64)
pnpm dist:desktop:dmg:arm64   # macOS DMG (Apple Silicon)
pnpm dist:desktop:linux       # Linux AppImage + .deb (x64)
```

## Verification

```sh
vp run typecheck              # typecheck workspace packages
pnpm check:changed            # fast changed-file gate (format, lint, knip, structure, typecheck, affected tests)
vp test run <test-files>      # targeted test iteration
```

Full serial verification gates and isolation rules are documented in the
[Exodus handbook](./docs/handbook/README.md).

## Documentation

- [Docs index](./docs/README.md)
- [Exodus handbook](./docs/handbook/README.md)
- [Fork baseline ledger](./docs/handbook/fork-baseline.md)
- [Development runbook](./docs/operations/development.md)
- [Release checklist](./docs/operations/release.md)
- [Repository instructions](./AGENTS.md)
- [Contributing](./CONTRIBUTING.md)

## License

[MIT](./LICENSE) — see [`NOTICE`](./NOTICE) for upstream snapshot attribution.
