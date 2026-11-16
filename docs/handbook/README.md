# Exodus handbook

Code-level invariants, pinned versions, and verified commands. Product
requirements stay in `.do-it/specs/` and `.do-it/plans/`; this directory
does not copy them. Product `build`, `typecheck`, and `test` must not
import `.do-it/`.

| Page | Owns |
| --- | --- |
| [versions.md](versions.md) | DSH and Alaya pins, engines, package manager |
| [source-build.md](source-build.md) | Coherent source artifacts, bootstrap and browser acquisition |
| [isolation.md](isolation.md) | Provider-free / user-data-free test runner |
| [native-wiring.md](native-wiring.md) | Cordis → Session → Gateway → Client evidence |

## Handoff

- **E01** reuses `packages/native-chain` host composition (real Session
  Controller + Gateway, fake LLM only) and its verified native browser roster;
  see [native-wiring.md](native-wiring.md). Do not rebuild a second host skeleton.
- **E05** (when unpaused) extends the native Client roster for product UI. Mock adapters must
  keep `dataSource: "mock_unwired"` on `ExodusDataPort`.
- Shared leaf: `@exodus/protocol` — branded ids, command envelope
  `requestId` / `expectedVersion`, event cursor `seq` | `resync`, `DataSource`,
  unknown Usage, `TurnState` exclusions, `ExodusDataPort`.

## Verified commands

First complete [source acquisition and installation](source-build.md), then:

```sh
pnpm build
pnpm typecheck
pnpm check:structure
pnpm check:isolation-policy
pnpm check:isolation-guard
pnpm test
pnpm check
```

## NOT_VERIFIED (do not treat as done)

- Whole-Turn frozen model selection (E01)
- npm `@deepseek-ai/dsh` tarball ≡ git `39163dd`
- Full product CLI/desktop and Client reconnect (Host unload/reload is proven)
- Alaya runtime (candidate metadata only)
- SQLite search/index opening (real query plugin runs with `openAt: 'never'`)
