# Pinned versions

Authoritative machine-readable pins: [`../../pins.json`](../../pins.json).

## Exodus workspace

- Node engine: `>=24.9.0` (stricter DSH requirement; host is Node v24.21.0)
- Package manager: `pnpm@12.3.4` (`>=12.3.4 <13`)
- DSH's own source workspace uses `pnpm@11.28.5`; Exodus does not lower
  engines to match that installer.

## DeepSeek Harness

- Git: `https://github.com/deepseek-ai/deepseek-harness.git`
- Commit: `39163dd30f703a79079e2d2446545cff3c453738`
- Declared version at that commit: `0.2.2-rc.3`
- Runtime: one source-built DSH/Cordis family; exact tarball hashes in
  [`../../source-artifacts.json`](../../source-artifacts.json), file overrides and
  install integrity in `pnpm-workspace.yaml` / `pnpm-lock.yaml`
- `npm view gitHead` was empty, so **npm tarball ≡ git `39163dd` is `NOT_VERIFIED`**
- License: MIT

The local `patches/dsh/39163dd-host-session-contracts.patch` is part of this
reproducible combination. All 145 DSH/Cordis artifacts, including unchanged native
`llm-retry`, come from that exact source tree; `source-artifacts.json` pins the
patched bytes. No patched/unpatched package mixing or registry DSH fallback is used.

Linux x64/glibc Host and the production browser shell are built and exercised.
[Source build](source-build.md) owns the acquisition recipe and supported targets.
The isolated upstream pnpm tarball integrity is also pinned in `pins.json`.

## Alaya

- Git: `https://github.com/tdwhere123/Do-SOUL-Alaya.git`
- Commit: `469e1908d1a9c6e8df101765d457c1a0dcc3a549` (**source metadata / candidate only**)
- `@do-soul/alaya-protocol` 41.1.0, `@do-soul/alaya` 0.3.11
- Both packages private/unpublished; **not installed, not a runtime gate**
- License: AGPL-3.0-only; sources are not copied into Exodus
- Runtime daemon/MCP/ACL/recall: `NOT_VERIFIED` (later Host-controlled MCP→tools)
