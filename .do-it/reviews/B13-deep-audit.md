# B13 Consolidated Audit, Purge, Architecture Simplification & Closure Ledger

Single living audit and execution document for **B13** (compressed after Stage A & Wave 2B-a to stay concise and scannable).

- **B13 Baseline SHA:** `20b578cd` (`B11` code finalized at `a4e31bd7`, docs sealed at `20b578cd`).
- **Preserved Out-of-Scope Boundaries:** peripheral packages per [backlog.md §1.1](../plans/backlog.md) (`source-control-*`, `issue-tracker-linear`, `secret-provider-onepassword`, `ssh`, `tailscale`, `desktop`, `mobile`, `device`, `speech`, `preview`, `workflows`), `DisabledExperiencePort` (Phase 2 Alaya stub), and formal product UI (`F0R`/`F1`/`F2`).

---

## 1. Stage A — Purge & Dual-Track Elimination (`DONE`, Verified at `bf4ba695` / `e38b1ab6`)

Four read-only Wave 1A auditors (`antigravity/gemini-4-neon high`, `grok/grok-4.6 xhigh`, `antigravity/gemini-4-hydrogen high`, `codex/gpt-6.2-sol high`) cataloged `74` findings (`R1-01..14`, `R2-01..28`, `R3-01..14`, `R4-01..18`). Fresh independent causal synthesis (`codex/gpt-6.2-astra xhigh`, committed at `e4c99003`) overturned two false-positive deletions (`RoomDeliveryDispatch` in live `runtimeLayer.ts`; `server.getSettings` Swift TestFlight contract) and scheduled 5 disjoint single-writer purge slices.

### 1.1 Wave 1B Execution Summary (**−4,687 net LOC**, 0 merge conflicts)

| Slice | Model | Commit → Merge | Net Diff | What Landed |
| --- | --- | --- | --- | --- |
| `W1B-1` | `antigravity/gemini-4-hydrogen xhigh` | `c327e67f` → `2e8d23db` | 75 files, **−1,989** | Deleted Claude `workflow-files/` (8 files), no-op `NativeChildWorkQuery`, `stopWorkflow` / `exodus_workflow_stop`, Codex `/feedback` upload chain, unavailable managed-install endpoints/atoms, unused `sourceControl.cloneRepository` WS method; rebound mobile `SubagentStopButton` to `AuthOrchestrationOperateScope`. |
| `W1B-2` | `codex/gpt-6.2-sol high` | `3219ab1c` → `0a93a8c2` | 33 files, **−715** | Deleted `Orchestrator.migration.test.ts` and unreachable `v1_import` / `prepareLegacyImport` runtime branches/fixtures; fixed `DelegatedChildTerminalRetry` (`queuePause.hold`), `observation.test.ts` live `orchestration_events` check, and turn-start/runtime-request copy. |
| `W1B-3` | `codex/gpt-6.2-sol high` | `8cffb3b6` → `ebec51ae` | 33 files, **−704** | Retired non-Pi manifest rows, ACP/Claude prompt wrappers & error tags, test-only ACP transition helper, startup subagent SQL lookup, 3 dead Claude error classes; unified Pi-local `exodus*` identifiers/events/request IDs/copy. |
| `W1B-4` | `grok/grok-4.6 xhigh` | `a8bee47a` → `8d739b07` | 52 files, **−239** | Deleted shadow `ChapterAnchor`, 3 persona aliases, 8 duplicate `create*DispatchCommand` wrappers, `exodus/mcp/index.ts`, `PersonaViews.ts` (inlined into `PersonaReads.ts`); moved `usageTestFormats.ts` to `testUtils/`; pruned dead `ProviderSettingsForm.tsx` copy; cleaned bounded host/PR/MCP/README/mobile copy. |
| `W1B-5` | `grok/grok-4.6 xhigh` | `854ccd87` → `bf4ba695` | 35 files, **−1,040** | Dropped zero-consumer `v1_import` / `importedNativeSession` contracts & unreachable `queuedRunRecovery` label; fixed `ProviderRegistry`/`DeviceService` copy assertions & `fork-baseline.md` B11 DDL wording; regenerated web/mobile i18n catalogs; re-measured `agentContextBudget.json` (`65922`, Δ `+2983`); tightened 13 structure ratchets (1 removed), dropped `guest/` + `mcpApps/` + deleted barrel allowlist. |

**Stage A Serial Gate (`854ccd87` / `bf4ba695`):** `pnpm typecheck` **28/28**, `pnpm lint` **0 errors**, `pnpm check:structure` **PASS** (`6,989` files / `28` workspaces, `errors=0 staleRatchets=0`), `knip` **0/0**, `pnpm i18n:check` **PASS**, `pnpm build` **6/6**, isolated Pi **5/5 files (142 tests)**.

---

## 2. Stage B — Deep End-to-End Chain Fixes, Core Optimizations & Pre-`F0R`/`F1` Boundary (`Wave 2B-a IN PROGRESS`)

Three read-only Wave 2A auditors (`codex/gpt-6.2-astra xhigh` Chains 1/3/5, `antigravity/gemini-4-neon high` Chains 2/4 & Pre-`F0R`/`F1` Boundary, `grok/grok-4.6 xhigh` `B13b2` DDL Blueprint & 17 Baseline Failure Forensics) ran on `e38b1ab6`. Fresh independent causal synthesis (`antigravity/gemini-4-hydrogen xhigh`, committed at `3eb18b34`) overturned Auditor C's `SC-12` downgrade into a confirmed P1 `fa0e7ed2` FIFO + `usage_limit` wake deadlock, deferred high-risk churn (`ProviderTurnStartService`, `EffectWorker`, `ProviderSessionManager`, `R4-08` managed auth), and locked 6 disjoint slices + sequential `B13b2`.

### 2.1 Wave 2B-a Execution Log (5/6 Merged; `W2B-3` In Flight — Code-Only Mode Active)

| Slice | Model | Commit → Merge | Scope & Key Resolutions | Verification Status |
| --- | --- | --- | --- | --- |
| `W2B-1` | `codex/gpt-6.2-sol high` | `c090c340` → `de37939b` | `SA-01` (explicit per-recipient `heldQueueDispositions`, deleted dispatch-time `withHeldQueueResumeIfPaused`), `SA-04` (pre-dispatch `requestReservation.ts` in `CommandAdmission.ts`), `SA-07` & `SA-OPT-03` (deterministic projection ordering + shared `workResultPublication.ts`). | **Verified** before resource limit: 56/56 tests (incl. isolated Pi + SIGKILL), 3/3 typecheck, lint/fmt green. |
| `W2B-2` | `codex/gpt-6.2-sol high` | `602c6127` → `ac0d3cfb` | `SA-02` & `SA-03` (transactional Run/ceiling/generation checks inside `RichContentService.createView` & `BotService.batchCreateBots`), `SA-05` (dropped `authorizeCallerReadFallback`), `SA-OPT-02/04` (shared human-source proof & MCP gating), `SB-OPT-03` (unified canonical SHA-256 digest & batched rich-content deletes). | **Verified** before resource limit: 38/38 tests (incl. revocation race & isolated Pi), server typecheck, lint/fmt/knip green. |
| `W2B-3` | `grok/grok-4.6 xhigh` | _in flight (code-only)_ | `SB-05` (`unknown` PR-watch recovery), `SB-06` (projectless/non-Main/close-reason PR watch fixes), `SB-09` (scheduled due bot-wake dispatch), `SB-13` (delete dead `recoverObservationExecutionInTx`), `SA-06`/`SA-08` (monotonic `idleSeq`, pin age & startup phase durations), `SB-OPT-06` (remove reactor `PullRequestSharedObservation` fallbacks). | `NOT_VERIFIED` (deferred per user resource directive). |
| `W2B-4` | `codex/gpt-6.2-sol high` | `c3eb0e64` → `3f165296` | `SB-03` (reject unsafe-handoff bindings in `segmentCommands.ts`), `SB-04` (atomic `orchestration_events` bring-back via `CommandAdmission.ts`), `SB-07` (empty-provider readiness + out-of-tx scratch alloc), `SB-OPT-01` (`forkService` typed deps & `mainSendPreflight` policy cleanup), `SB-OPT-02` (decomposed 2,781-LOC `packages/provider-pi/src/server/adapter.ts` into 10 focused `session/runtime/*.ts` modules + simplified `status.ts`). | Partial pre-stop (`adapter.test.ts` 176/176, 3/4 Pi suites); final serial gate `NOT_VERIFIED` (deferred). |
| `W2B-5` | `antigravity/gemini-4-hydrogen xhigh` | `a5f62636` → `58f57046` | `SB-01` (`MilestoneDeepLink` same-Bot + lifecycle checks & layer mount), `SB-02` (Main binding `pointer.version` in both contracts & client-runtime), `SA-OPT-01` (removed 10-service Room fallback in `CommandDispatch.ts`), `SB-08`/`SB-OPT-07` (wired `rich_view.action` + 8 new Exodus WS RPCs in `exodusQueryHandlers.ts` & `observationQuery.ts`), `SB-10..12`/`SB-OPT-04/05` (`@exodus/shared/exodus*` subpaths & `resolveSelectableModel`). | `check:structure` PASS (`7,002` files, `errors=0 staleRatchets=0`); `pnpm` tests/typecheck `NOT_VERIFIED` (deferred). |
| `W2B-6` | `grok/grok-4.6 xhigh` | `06a5b8c0` → `98fe0e91` | `SC-01..09` (split awareness SQL from shell `COUNT(*)`), `SC-10..11` (cross-instance `queue_after_active`), `SC-12` (`usage_limit` wake + user provider-switch deadlock fix), `SC-13..17` (`ProviderSwitch`, `PiReplayFixtures`, `core.test.ts`, `cli/app.test.ts` ownership lock). | Partial pre-stop (`ProjectionStore` 62/62, `CommandPolicy` 29/29); final serial gate `NOT_VERIFIED` (deferred). |

### 2.2 Planned `B13b2` SQLite DDL Consolidation Blueprint (Deferred Until After Stage B2 Decisions)

- **Dead objects verified (`0` non-test readers):** `orchestration_v2_events`, `orchestration_v2_command_receipts` (clean `runtimeLayer.test.ts:13075-13076`), `orchestration_v2_thread_launch_workflows` (clean `migrate-dev-db.ts`), `orchestration_v2_provider_turns_codex_native_id_idx`, `exodus_work_attempts_item_idx`, `exodus_room_messages_room_seq_idx`, `idx_scheduled_tasks_project`.
- **Target baseline:** `001_EngineBaselineV2.ts`, `002_WorkflowsBaseline.ts`, `003_ExodusBaseline.ts` (with `<= 11` cohesive helper files under `Migrations/exodus/`), retired-name conflict guard for `004..012`, removal of `migrateWithSourceTableRebuild`, `sqlite_master` normalized equivalence test, `PRAGMA foreign_key_check`, `EXPLAIN QUERY PLAN` assertions, and full `scripts/ci/repository-structure-policy.json` ratchet contraction.

---

## 3. Stage B2 — Architectural Simplicity & Long-Term Maintainability Deep Review (Backend & Shared/Client-Runtime Only)

**Scope:** `apps/server`, `packages/contracts`, `packages/shared`, `packages/client-runtime`, `packages/provider-core`, `packages/provider-pi` (NO Web/Mobile/Desktop UI implementation).
**Trigger:** Launched right after `W2B-3` merges (all Wave 2B-a code landed on `main`), BEFORE `B13b2`, `B13e1..e5`, and formal `F0R`/`F1`.
**Principle:** Independently verify every hypothesis against actual source code & product specs — do **not** assume any preliminary question is already a confirmed defect; goal is fewer concepts, single state authorities, cleaner dependency topology, and lower long-term maintenance cost (for `F1`, Alaya, and future runtimes like DSH).

### 3.1 Five Focus Axes (Read-Only Multi-Reader Audit → Independent Causal Synthesis → User Decision Gate)

1. **Axis 1 — Runtime Neutrality (`Pi-only` as current choice, not permanent lock-in):** Inspect `PiModelSelection`, `ExplicitPiModelSelection`, Bot Model Readiness, `ExecutionSnapshot`, model resolution (`resolveSelectableModel`, `DEFAULT_PROVIDER_DRIVER_KIND` — verify `W2B-5`'s `"pi"` default vs runtime-instance-supplied models/capabilities), and capability descriptors. Keep generic execution contracts without speculative multi-runtime abstractions.
2. **Axis 2 — Global Backend Dependency Topology:** Audit global module dependency graph between `orchestration-v2` and `exodus`, plus execution / domain / persistence / authorization / context boundaries; flag duplicate authorities, pass-through wrappers, dynamic layer rebuilding, and over-abstraction.
3. **Axis 3 — Directory & Module Organization:** Audit folder cohesion, public exports, and dependency depth across backend & shared packages — specifically the flat sprawl in `packages/client-runtime/src/` & `state/` (propose domain-organized frontend foundation) and micro-fragmentation inside `apps/server/src/exodus/` (no mechanical line-count splitting).
4. **Axis 4 — Further Deletion & Simplification (Consumer-Driven, Beyond Knip):** Audit remaining T3 compatibility logic, unnecessary provider abstractions, duplicate schemas/state predicates, pointless middle layers, and public exports → classify into `Delete Now` | `Refactor/Converge` | `Must Keep` | `Post-F1 Only`.
5. **Axis 5 — Core Algorithms & State Consistency (Combinatorial Invariants):** Re-check combinatorial interactions across Queue + Steer + Pause + Provider Switch + Room Delivery + Worker + Observation Wake; check DB / Event Log / Projection / Client State for multiple authorities — specifically **Observation Delivery timestamp ordering** and whether the new `exodus.observation.subscribe` / `exodus.richContent.*` / `exodus.lifecycle.*` APIs cleanly reuse the existing snapshot/cursor/delta/reconnect sync architecture instead of forming a second sync system.

### 3.2 Stage B2 Findings & Synthesis

_(Pending `W2B-3` merge → Wave B2 read-only audit.)_

---

## 4. Stage C — In-Flight Code Slices & Deferred E2E

- **`B13c`** (`apps/web/src/exodus/debug/`): _in flight (code-only, `--no-verify`)_.
- **`B13d`** (`scripts/exodus/`): _in flight (code-only, `--no-verify`)_.
- **`B13e1..e5`** (4-journey + cross-domain E2E suites): _held until after Stage B2 decisions & `B13b2` DDL squash_.

---

## 5. Stage D — Serial `pnpm` Verification Gate & `S01–S36` Closure

- **Held per user resource directive:** ZERO `pnpm` / `vp` / `typecheck` / `test` / `lint` / `knip` / `build` runs until user signals machine resources are ready; coordinator will run serial verification gates proactively once signaled.
