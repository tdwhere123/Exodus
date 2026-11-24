# Exodus handbook

Code-level entry for this snapshot fork. Product requirements stay in
`.do-it/specs/` and `.do-it/plans/`. This directory does not copy them.
Product `build`, `typecheck`, and `test` must not import `.do-it/`.

Pinned toolchain and T3 SHA live in [`pins.json`](../../pins.json). Do not
duplicate version numbers here.

| Page                                 | Owns                                                  |
| ------------------------------------ | ----------------------------------------------------- |
| [fork-baseline.md](fork-baseline.md) | T3 baseline SHA, module map, T3/Pi core-change ledger |

## Full verification gates

Use Node `26.13.1` and pnpm `12.14.0` (`pins.json`). From the repository
root:

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm check:structure
pnpm test
```

`pnpm check:changed` is the fast changed-file gate (format, lint, knip,
repository structure, affected typecheck and tests). Use it while iterating
on a slice. It is not a substitute for the full commands above after
integration.

Iterate on a few files with `vp test run <files>`. Typecheck a package
through `vp run typecheck` (each package runs `effect-tsgo tsrs --noEmit`).

## Isolation

Never read, write, or bind the data directories, ports, or services of the
user's installed T3 Code. Tests must not read `~/.t3`, `~/.pi`, `~/.codex`,
`~/.claude`, or `.env` secrets, and must not call paid models. Isolation
owners and the change ledger are in [fork-baseline.md](fork-baseline.md).
