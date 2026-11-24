# Contributing

Exodus is a pre-release, single-user local-first personal agent and
collaborative environment. Work happens as scoped local slices on this tree.

Canonical instructions are in [AGENTS.md](./AGENTS.md). Product decisions,
cards, and write-scope rules live there and in `.do-it/`. Verification gates
are in [docs/handbook/README.md](./docs/handbook/README.md).

## Local verification

From the repository root, after `vp i`:

```sh
vp run typecheck
pnpm check:changed
```

Iterate on a few files with `vp test run <files>`. Documentation-only changes
need a `git diff` inspection and valid links. After integration, run the serial
full gates in the handbook (`pnpm build`, `pnpm typecheck`, `pnpm lint`,
`pnpm check:structure`, `pnpm test`).

Stay inside the assigned card's write scope. Remote push, pull requests, and
releases need explicit authorization.
