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
- Commit: `15a435d17c88aad38b681d22e695a3ae09c137e7`
- `@do-soul/alaya-protocol` 44.0.0, `@do-soul/alaya` 0.3.11
- Both packages private/unpublished; never installed into Exodus `node_modules` or bundled into MIT artifacts
- License: AGPL-3.0-only; sources are not copied into Exodus
- Runtime boundary: optional process-isolated subprocess (`node .../bin/alaya.mjs mcp stdio` / CLI JSON with isolated `XDG_CONFIG_HOME` + `DATA_DIR`); workspace remains 100% usable when Alaya is unconfigured (`not_configured`)
