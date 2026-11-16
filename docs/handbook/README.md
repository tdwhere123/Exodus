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

- **E01** has a real Cordis business plugin on `packages/native-chain`, with
  native Session Controller/Gateway/Inbox/JSONL, SQLite, strict shared RPC and
  explicit creation admission. See [native-wiring.md](native-wiring.md).
  Its completion does not authorize E02 or later implementation.
- **E05** (when unpaused) extends the native Client roster for product UI. Mock adapters must
  keep `dataSource: "mock_unwired"` on `ExodusDataPort`.
- Shared leaf: `@exodus/protocol` — branded ids, command envelope
  `requestId` / `expectedVersion`, event cursor `seq` | `resync`, `DataSource`,
  unknown Usage, `TurnState` exclusions, `ExodusDataPort`, Bot/binding/freeze/
  delivery/lifecycle/event contracts, `ExodusHostPort` and runtime RPC codecs.
- Host: `@exodus/host` — SQLite WAL store, Bot identity, Main bindings,
  frozen send, native Session Controller gate, lifecycle barriers.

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

## Explicit exclusions / NOT_VERIFIED

- Queued-item → Steer conversion (explicitly unavailable; native remove-then-steer
  is not atomically recoverable; keep explicit new Steer)
- npm `@deepseek-ai/dsh` tarball ≡ git `39163dd`
- Full product CLI/desktop and Client reconnect (Host unload/reload is proven)
- Alaya runtime (candidate metadata only)
- Native Session-query SQLite index opening (`openAt: 'never'`); authorized
  cold Main search uses native JSONL, not a claimed SQLite search index.
- One native browser bootstrap run returned 401 before Session readiness;
  subsequent full-suite and three isolated browser checks passed. Its cause is
  `NOT_VERIFIED`; diagnostics record paths/cookie metadata, never credentials.
