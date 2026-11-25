# Exodus handbook

Code-level entry for this snapshot fork. Product requirements stay in
`.do-it/specs/` and `.do-it/plans/`. This directory does not copy them.
Product `build`, `typecheck`, and `test` must not import `.do-it/`.

Pinned toolchain and T3 SHA live in [`pins.json`](../../pins.json). Do not
duplicate version numbers here.

| Page                                 | Owns                                                  |
| ------------------------------------ | ----------------------------------------------------- |
| [fork-baseline.md](fork-baseline.md) | T3 baseline SHA, module map, T3/Pi core-change ledger |

## Verification gates

Use Node `26.13.1` and pnpm `12.14.0` (`pins.json`). Verification uses a **tiered gate** so routine restructuring cards stay fast (3–5 minutes) while milestone closures verify the entire repository.

### Routine card integration gate (`B4R4`, `B5–B12`)

From the repository root:

```sh
pnpm typecheck
pnpm lint
pnpm check:structure
pnpm run knip:check:files && pnpm run knip:check:exports
```

Add `pnpm build` only when package manifests, public exports, or packaged `dist/` entrypoints change.

Then run targeted dynamic tests (with `--maxWorkers 2` under WSL2):

1. Tests for the card's own domain and every affected consumer/caller;
2. The fixed **Exodus / real-Pi core red-line smoke** (~60–90s): `CommandAdmission`, `SourceAuthorization`, `piToolCeiling`, `piNodeTransportGuard`, `executionMcp`, `personaMcp`, and `personaInjection`.

Do **not** run all 25,000+ inherited workspace tests on routine intermediate cards.

### Milestone full verification gate (`B13` backend closure, or repo-wide refactors)

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm check:structure
pnpm run knip:check:files && pnpm run knip:check:exports
pnpm test
```

`pnpm check:changed` is the fast changed-file gate (format, lint, knip, repository structure, affected typecheck and tests) for iterating inside a slice. Iterate on a few files with `vp test run <files>`. Typecheck a package through `vp run typecheck` (each package runs `effect-tsgo tsrs --noEmit`).

## Isolation

Never read, write, or bind the data directories, ports, or services of the
user's installed T3 Code. Tests must not read `~/.t3`, `~/.pi`, `~/.codex`,
`~/.claude`, or `.env` secrets, and must not call paid models. Isolation
owners and the change ledger are in [fork-baseline.md](fork-baseline.md).
