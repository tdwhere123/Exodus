# Testing

Verification gates, test-writing rules, wire/runtime regression budgets, and real-app scenarios.
Toolchain versions (Node `26.13.1`, pnpm `12.14.0`) are pinned in [`pins.json`](../pins.json).

## Verification gates

- **Fast slice check:** run `pnpm check:changed` (format, lint, knip, structure, affected typecheck
  and tests), iterate on specific files via `pnpm exec vp test run <files>`, or typecheck one
  package with `vp run typecheck` (`effect-tsgo tsrs --noEmit`).
- **Routine integration gate:** run from repo root (add `pnpm build` when manifests, exports, or
  `dist/` entrypoints change):
  ```sh
  pnpm typecheck
  pnpm lint
  pnpm check:structure
  pnpm run knip:check:files && pnpm run knip:check:exports
  ```
  Then run targeted tests (`--maxWorkers 2` locally under WSL2): tests for the changed domain and
  affected consumers, plus the Exodus / real-Pi core red-line smoke (`CommandAdmission`,
  `SourceAuthorization`, `piToolCeiling`, `piNodeTransportGuard`, `executionMcp`, `personaMcp`,
  `personaInjection`).
- **Full repository gate** (milestone closures or repo-wide refactors): run
  `pnpm install --frozen-lockfile`, `pnpm build`, the four routine commands above, and `pnpm test`.

## Isolation

Never read, write, or bind host user state (`~/.pi`, `~/.codex`, `~/.claude`, installed app data
directories, or `.env` secrets) or another app's ports and services. Tests use the local
programmable model endpoint only — zero paid model calls.

## Writing tests

- **Test behavior that can break:** orchestration and event-sourcing, provider protocol translation,
  auth/permission guards, persistence and migrations, external-format parsing, race fixes, and
  changed bug-fix logic. Skip type guarantees, trivial wiring, static copy, and mock-call mirrors.
- **Extend before adding:** add a row or assertion to an existing test or table when one fits.
- **One layer only:** test at the lowest layer that fails before the fix; do not duplicate across
  wrappers, call sites, or web/mobile copies.
- **Browser vs unit:** write browser tests only when a real browser is needed (layout, scrolling,
  focus/pointer input, real workers, or hook-wired components). Keep pure logic in sibling
  `*.logic.test.ts` unit tests.
- **Bug-fix proof:** logic, data, state, and protocol bugs get a failing test first; purely visual
  bugs use before/after captures instead of brittle UI tests.

## Waiting for work

The server is event-sourced and runs side effects after command commit. Drain the effect worker
(`OrchestrationEffectWorkerV2.drain` in
[`EffectWorker.ts`](../apps/server/src/execution/effects/EffectWorker.ts)) or await the specific
persisted event, `Deferred`, or `Queue` — never sleep or poll.

- `it.effect` runs on `TestClock` (`Effect.sleep` advances only via `TestClock.adjust`); reserve
  `it.live` for real subprocess or network fixtures.
- No `yieldNow`/sleep polling loops, no per-test timeout or `retry`, and no `performance.now()` or
  `Date.now()` elapsed-time deltas.
- Browser tests assert with `expect.element` or `vi.waitFor` (never `requestAnimationFrame` or
  `transitionend`). `vi.mock` factories must not spread modules that pull in Shiki or diff workers.
- Skipped tests require a reason on the line above: `// quarantine: #1234 <why>`.
- Enforced by lint: `exodus/no-test-timeout-or-unreasoned-skip`,
  `exodus/no-frame-waits-in-browser-tests`, `exodus/no-wall-clock-in-tests`,
  `exodus/no-real-time-wait-in-tests`, `exodus/no-polling-loop-in-tests`.

## Web browser tests

Browser tests (`*.browser.test.{ts,tsx}`) render with `await using screen = await render(...)` from
[`apps/web/test/render.tsx`](../apps/web/test/render.tsx) (`exodus/require-disposable-render`):

- Acquire post-mount spies/fake timers _after_ `render(...)` so disposal precedes unmount; acquire
  first-render inputs _before_ `render(...)`.
- Helpers that render then wait/click must hold `screen` in an `AsyncDisposableStack` and `move()`
  it out only on success so failed waits still unmount.
- Pass a fresh element to every `rerender`. Avoid lifecycle hooks and module-level mutable state
  (reset shared mock state in a `setup()` call at the top of each test). `router` defaults on; pass
  `router: false` only with a one-line comment explaining why.

## Performance regression checks

Run the execution wire/projection regression suite when changing projection schemas, paging, shell
sync, or thread state:

```sh
vp run test:perf:v2-wire
```

Key invariants across `test:perf:v2-wire`,
[`transferBudgetV2.integration.test.ts`](../apps/server/integration/transferBudgetV2.integration.test.ts)
(CI summary rows in
[`TransferBudgetReport.integration.ts`](../apps/server/integration/TransferBudgetReport.integration.ts)),
and [`ws.test.ts`](../apps/server/test/transport/ws/ws.test.ts):

- **Bounded windows and wire omission:** protocol 5 cold opens and HTTP history pages target ~1 MiB
  encoded rows and defer large work groups until expanded; resume catch-up caps replay at 128
  events / 1 MiB before falling back to a snapshot. Raw command output, dynamic-tool results, and
  inline file-change bodies stay off the wire; live command output streams only via
  `execution.subscribeCommandOutput` backed by
  [`CommandOutputHub.ts`](../apps/server/src/execution/sessions/CommandOutputHub.ts).
- **Shell & config budgets:** initial shell payloads carry active navigation rows only; shell
  resumes send deltas plus compact repo metadata; initial server config keeps provider metadata
  under 1 KiB when catalog digests and status deltas are requested.
- **Event store, recovery & background work:** sequence cursors seek indexes rather than scanning
  history; startup selects recovery candidates from projections; rebuild replays bounded pages;
  settlement and read receipts avoid decoding full history; trace/provider logs use serialized
  async writes; relay awareness coalesces per-thread updates with bounded retry. Focused suites:
  `OrchestrationEventStore.sequence.test.ts`, `ProjectionRecovery.test.ts`,
  `ProjectionSettlement.test.ts`, `ThreadSettlementService.test.ts`, `runtimeLayer.test.ts`.

## Real-app e2e scenarios

Scenarios under [`scripts/scenarios/`](../scripts/scenarios) (`*.e2e.ts`) verify one end-to-end
behavior against a real server on an isolated home (`.exodus/scenarios`), real HTTP/WS, a real
browser, and pinned Pi backed by the local OpenAI-compatible replay server
([`pi-replay-server.ts`](../scripts/scenarios/pi-replay-server.ts); see
[development.md](./development.md#replay-provider)). Keep `agent.act` and `agent.assert` out.

```sh
vp run scenarios                                                   # run all scenarios
vp run scenarios replay-turn-streams.e2e.ts --headed               # run one file
vp run scenarios:prove scripts/scenarios/<name>.e2e.ts --base main # prove a fix base vs HEAD
```

- Write one test per file using the seeding/navigation helpers in
  [`exodus.ts`](../scripts/scenarios/exodus.ts). Seed projects and threads before opening, navigate
  by direct link rather than sidebar clicks, capture `app.screenshot("label")` where the bug shows,
  and assert only the bug condition. Pass extra env vars via `EXODUS_SCENARIO_INHERIT_ENV`.
- Run one scenario at a time per checkout. [`prove-scenario.ts`](../scripts/dev/prove-scenario.ts)
  compares base vs head in a temporary worktree and writes `scripts/.e2e/prove/proof.json` (exit
  `0`: fails on base and passes on head; `1`: unproved; `2`: app failed to start; `3`: scenario
  stopped before assertion). Scenarios do not cover desktop IPC, native mobile, live external model
  providers, or real streaming timing regressions.
