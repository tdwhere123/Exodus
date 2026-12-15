---
name: test-exodus-app
description: Verify Exodus web or desktop flows against isolated development state, including gallery rendering, browser interactions, and real client/server boundaries. Use for app testing or frontend change verification; do not use as proof of native mobile behavior or as permission to implement a diagnosis-only request.
---

# Test Exodus App

Read the task's acceptance criteria and [repository gates](../../../docs/handbook/README.md).
Use `frontend-review` for visual and interaction judgment; this skill owns the
test environment and evidence. Do not repeat the full repository suite for
every small change.

## Select the actual verification surface

1. Inspect available browser/desktop capabilities and existing test commands.
   If the host provides Exodus `preview_status` / `preview_open`, follow their
   current returned documentation. Otherwise use the available supported
   browser tooling or the repository's existing Vitest Browser tests.
2. Default to the actual app with disposable local backend, real client state
   and normal routing. Use the local programmable endpoint for model responses.
   For visual comparisons hold data, state, viewport, zoom and timing fixed.
   Temporary browser styles establish appearance only.
   Optional development aids include `/_gallery` for isolated atoms,
   `/_gallery/specimen` for fixtures and `/_gallery/lab` for timed replay.
   Return to the real flow for integration, RPC, persistence and authorization.
3. If an essential browser or desktop surface is unavailable, complete the
   meaningful static/unit checks and mark the remaining seam `NOT_VERIFIED`.
   Do not invent tool names, emulate a pass, or add a new automation framework.

## Start or reuse isolated state

- From the checkout root, reuse this task's healthy `vp run dev` process or
  start it and retain its PID/session. Read actual ports and base directory
  from output; do not assume default ports or set `VITE_HTTP_URL` / `VITE_WS_URL`.
- Use only the worktree's disposable `.exodus` state. Do not read/copy live
  `~/.exodus`, `~/.t3`, `~/.pi`, `~/.codex`, `~/.claude`, or user `.env` data.
- Tests use the existing local programmable Pi/model harness. No paid model
  calls. A historical replay script or `window.t3dev` example is not a promise
  that the current runtime exposes that interface: inspect its owner first.
- When SQLite inspection or fixtures are necessary, read
  [sqlite-fixtures.md](references/sqlite-fixtures.md). Prefer real application
  commands for behavior that the test claims to verify.
- The current source CLI entry is
  `apps/server/src/composition/startup/bin.ts`. Check its help and the relevant
  command owner before using flags; `apps/server/src/bin.ts` is retired.

## Exercise the changed behavior

Choose a small reproducible scenario covering the change and its nearest
failure or interruption. Use realistic Chinese/English content and actual
states. Relevant frontend cases include IME composition, focus return, nested
Portal dismissal, stream/scroll anchoring, rapid target changes, retry after
unknown outcome, or disabled-view subscriptions. Select cases by the touched
boundary, not a fixed cross-product checklist.

The current web runner is Vitest with unit and browser projects; browser tests
live under `apps/web/test/**/*.browser.test.{ts,tsx}` and use its Playwright
provider. In `apps/web`, use `vp test run --project browser <test-file>` for
an existing targeted test, or `--project unit` for a pure unit test. Confirm
current scripts/configuration before use. Do not import `@playwright/test`
assertions into Vitest by assumption.

Permission, runtime, SQLite/outbox, and recovery changes need a real-boundary
success plus denial/revocation/recovery case as applicable. A mocked response
cannot establish these properties. A local full gate shares one heavy process
slot with other worktrees on the constrained development host.

## Report and teardown

Record tested SHA, disposable fixture, browser/platform, commands, observations,
and remaining `NOT_VERIFIED` seams. Keep screenshots and logs task-local unless
delivery is requested; never publish tokens, pairing URLs, or personal data.

Stop only processes you spawned or positively identified as belonging to this
checkout. Do not use `pkill -f`. Retain the environment while iterating, then
remove disposable connections and close only this task's sessions.
