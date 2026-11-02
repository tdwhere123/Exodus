# Upstream lock — Pi Durable

## Source

- Package: `@earendil-works/pi-durable`
- Registry: npm
- Repository: `https://github.com/earendil-works/pi` (`packages/durable`)
- License: MIT

## Locked version

- Exact version: **1.4.0**
- Declared at repo root `package.json` and `@exodus/runtime` dependencies
- Companion: `@earendil-works/pi-ai` (transitive; fauxProvider for tests)

## Compatibility / upgrade

1. Bump only via explicit lock change in root + runtime `package.json`, then `pnpm install`.
2. Re-run runtime Pi adapter contract suite (`pnpm --filter @exodus/runtime test`) and root `pnpm test:boundary`.
3. Re-run upstream probe scripts under `tests/upstream/` when storage/harness semantics may shift.
4. Adapter code under `apps/runtime/src/pi/**` owns all direct wiring changes; other packages must not import Pi.
5. Do not enable `pi --mode rpc`, a second AgentSession store, or a second Agent Loop in V1.

## Reused surfaces (adapter)

| Surface | Role |
| --- | --- |
| `Harness.open` / `close` / `resume` / `inspect` | Lifecycle, unique writer host |
| `GenerationTask` + `hook(..., { beforeRequest })` | Snapshot-then-inject |
| `defineExtension` / `defineTool` / `section` | Durable Extension + prompt sections |
| `MemoryStorage` / `openNodeSqliteStorage` | Session storage |
| `NodeExecutionEnv` | ExecutionEnv wiring |
| `watchEvents` / `viewState` | View subscription |
| Task memos (`HookApi.memo`) | Persist full context snapshot across recovery |

## Regression evidence

Recorded under the engineering evidence pack for this adapter (CLAIMS / raw logs). Engineering self-test ≠ verification acceptance.
