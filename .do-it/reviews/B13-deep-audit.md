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

## 2. Stage B — Deep End-to-End Chain Fixes, Core Optimizations & Pre-`F0R`/`F1` Boundary (`DONE`, Verified at `953fcb4b`)

Three read-only Wave 2A auditors (`codex/gpt-6.2-astra xhigh` Chains 1/3/5, `antigravity/gemini-4-neon high` Chains 2/4 & Pre-`F0R`/`F1` Boundary, `grok/grok-4.6 xhigh` `B13b2` DDL Blueprint & 17 Baseline Failure Forensics) ran on `e38b1ab6`. Fresh independent causal synthesis (`antigravity/gemini-4-hydrogen xhigh`, committed at `3eb18b34`) overturned Auditor C's `SC-12` downgrade into a confirmed P1 `fa0e7ed2` FIFO + `usage_limit` wake deadlock, deferred high-risk churn (`ProviderTurnStartService`, `EffectWorker`, `ProviderSessionManager`, `R4-08` managed auth), and locked 6 disjoint slices + sequential `B13b2`.

### 2.1 Wave 2B-a Execution & Verification Log (6/6 Merged + Verified at `953fcb4b`)

| Slice | Model | Commit → Merge | Scope & Key Resolutions | Verification Status |
| --- | --- | --- | --- | --- |
| `W2B-1` | `codex/gpt-6.2-sol high` | `c090c340` → `de37939b` | `SA-01` (explicit per-recipient `heldQueueDispositions`, deleted dispatch-time `withHeldQueueResumeIfPaused`), `SA-04` (pre-dispatch `requestReservation.ts` in `CommandAdmission.ts`), `SA-07` & `SA-OPT-03` (deterministic projection ordering + shared `workResultPublication.ts`). | **PASS:** 56/56 tests (incl. isolated Pi + SIGKILL). |
| `W2B-2` | `codex/gpt-6.2-sol high` | `602c6127` → `ac0d3cfb` | `SA-02` & `SA-03` (transactional Run/ceiling/generation checks inside `RichContentService.createView` & `BotService.batchCreateBots`), `SA-05` (dropped `authorizeCallerReadFallback`), `SA-OPT-02/04` (shared human-source proof & MCP gating), `SB-OPT-03` (unified canonical SHA-256 digest & batched rich-content deletes). | **PASS:** 38/38 tests (incl. revocation race & isolated Pi). |
| `W2B-3` | `grok/grok-4.6 xhigh` | `0e10e38a` → `a9371d05` (+ `953fcb4b`) | `SB-05` (`unknown` PR-watch recovery; coordinator added `json_valid(coalesce_key)` guard in `953fcb4b`), `SB-06` (projectless/non-Main/close-reason PR watch fixes), `SB-09` (scheduled due bot-wake dispatch), `SB-13` (deleted dead `recoverObservationExecutionInTx`), `SA-06`/`SA-08` (monotonic `idleSeq`, pin age & startup durations), `SB-OPT-06` (reactor `PullRequestSharedObservation` wiring). | **PASS:** 11/11 suites (311/311 tests, incl. `recovery.test.ts` 13/13, `ScheduledTaskService.test.ts` 29/29, `ProviderSessionManager.test.ts` 82/82). |
| `W2B-4` | `codex/gpt-6.2-sol high` | `c3eb0e64` → `3f165296` | `SB-03` (reject unsafe-handoff bindings in `segmentCommands.ts`), `SB-04` (atomic `orchestration_events` bring-back via `CommandAdmission.ts`), `SB-07` (empty-provider readiness + out-of-tx scratch alloc), `SB-OPT-01` (`forkService` typed deps & `mainSendPreflight` policy cleanup), `SB-OPT-02` (decomposed 2,781-LOC `packages/provider-pi/src/server/adapter.ts` to 347 LOC + 10 `session/runtime/*.ts` modules; shrunk `checkPiProviderStatus` to 177 LOC). | **PASS:** 11/11 suites (328/328 tests, incl. `adapter.test.ts` 176/176, `status.test.ts` 26/26, isolated Pi suites). |
| `W2B-5` | `antigravity/gemini-4-hydrogen xhigh` | `a5f62636` → `58f57046` (+ `f279b823`/`953fcb4b`) | `SB-01` (`MilestoneDeepLink` same-Bot + lifecycle checks & layer mount), `SB-02` (Main binding `pointer.version` in contracts & client-runtime), `SA-OPT-01` (removed 10-service Room fallback in `CommandDispatch.ts`), `SB-08`/`SB-OPT-07` (wired `rich_view.action` + 8 new Exodus WS RPCs), `SB-10..12`/`SB-OPT-04/05` (`@exodus/shared/exodus*` subpaths & `resolveSelectableModel`). Coordinator removed 5 unused `create*QueryInvoker` wrappers in `f279b823`. | **PASS:** 50/50 suites (303/303 tests, incl. `exodusQueryHandlers.test.ts`, `milestoneDeepLink.test.ts`, `exodusDebugInspector.test.ts`). |
| `W2B-6` | `grok/grok-4.6 xhigh` | `06a5b8c0` → `98fe0e91` | `SC-01..09` (split awareness SQL from shell `COUNT(*)`), `SC-10..11` (cross-instance `queue_after_active`), `SC-12` (`usage_limit` wake + user provider-switch deadlock fix), `SC-13..17` (`ProviderSwitch`, `PiReplayFixtures`, `core.test.ts`, `cli/app.test.ts` ownership lock). | **PASS:** 5/5 suites (142/142 tests) + `PiReplayFixtures` (8/8) + `ProviderSwitch` PASS. |

- **Post-Wave-2B / `B13c` / `B13d` Full Serial Static Gate (`953fcb4b`):** `pnpm check:structure` **PASS** (`7,029` files / `28` workspaces, `errors=0 staleRatchets=0`), `pnpm i18n:check` **PASS**, `pnpm typecheck` **28/28 PASS**, `pnpm lint` **0 errors**, `knip:check:files` **0 issues**, `knip:check:exports` **0 issues**.
- **Pre-existing Legacy Test Debt Observed (`NOT` Wave 2B regressions, must reconcile before Stage D full `pnpm test`):** `apps/server/src/orchestration-v2/runtimeLayer.test.ts` has 17 pre-existing failing assertions left over from B12 (`fa0e7ed2` strict FIFO queue hold / explicit `heldQueueDisposition` / `isPlainTextQueuedMessage`) and B9 (`runtime-request.respond` `idempotentNoop`). PR-watch `#3` cache bleed was fixed cleanly in `953fcb4b` via `Layer.fresh(PullRequestSharedObservation.layer)`.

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

### 3.2 Stage B2 Dual-Synthesis Verdict & Decision Gate (`AWAITING USER APPROVAL`)

Three read-only auditors — **Reader 1** (`codex/gpt-6.2-astra xhigh`, Axes 1 & 4), **Reader 2** (`antigravity/gemini-4-neon high`, Axes 2 & 3), and **Reader 3** (`grok/grok-4.6 xhigh`, Axis 5) — completed full source audits on post-W2B `main`. Two independent synthesizers — **Astra (`codex/gpt-6.2-astra xhigh`)** and **Hydrogen (`antigravity/gemini-4-hydrogen xhigh`)** — cross-checked every claim against `main` (`3db5d1f7`+) and agreed on **HOLD `B13b2` / B13 seal — Recommend Option B**.

#### Cross-Synthesis Corrections (False Positives & Blind Spots Resolved)
- **Live consumer of `exodus.observation.subscribe` (Astra caught):** `B13c` debug inspector (`apps/web/src/exodus/debug/exodusDebugClient.ts:86`, `useExodusDebugInspector.ts:206`) *already* subscribes and folds updates — deferring protocol defects until `F1` leaves a live defect in place.
- **Confirmed `M4` SQLite crash (Astra predicted → live-reproduced & fixed in `953fcb4b`):** `observationRecovery.ts:66` ran `json_extract(coalesce_key, ...)` on plain-text PR-watch keys before receipt lookup; guarded with `CASE WHEN json_valid(coalesce_key) ...` and verified 13/13 in `recovery.test.ts`.
- **Overturned Reader 2 / Hydrogen deletion false positives:** `@exodus/client-runtime/assembly-highlighting` is side-effect-imported by Web & Mobile (`syntaxHighlighting.ts:1`, `highlightLanguage.ts:1`); `@exodus/shared/schemaYaml` is used by `scripts/distribution/build-cli-archive.ts:19` & `scripts/dev/sync-reference-repos.ts:14`; `@exodus/provider-pi/settings` is used by `runtimeRegistry.test.ts:12`; `packages/client-runtime` physical moves are **not** zero-touch because `apps/mobile/metro.config.js:93` names physical directories and `ThreadLiveEventCoalescer.test.ts:25` imports client source directly.
- **`Main × Hold` observation wake (`B2-R3-07`) policy nuance:** Astra recommends keeping hold refusal (do not invent automatic replay for side effects without a product decision) while surfacing the reason cleanly; Hydrogen proposed `'suppressed_paused'` status. Treat as an explicit user choice below.

#### Verified Priority Matrix

- **Tier 1 — `PRE_B13_MUST` (Correctness, Coverage Lies & Pre-`B13b2` Schema Authority):**
  - **`M1` (Axis 1):** `evaluateBotModelReadiness` discards `resolveSelectableModel`'s canonical `provider/id` slug and returns the raw Bot preference (plus `"Pi default"` display name bypasses `"default"` check) → `ready` selection fails `ExplicitPiModelSelection` freeze in Main/Room/Fork/Work. Fix: single shared selection resolver returning canonical slug + explicit rejection of both Pi placeholder spellings.
  - **`M2` (Axis 1):** Effective `effort` escapes validation (Main/Fork default `"medium"`, Worker `"off"`, Room validates after substitution, `null` skips `isModelEffortSupported`, and Pi's omitted `thinkingDescriptor` on non-reasoning models is misread as supporting any effort). Fix: single effective-effort resolver distinguishing known non-reasoning models from missing capability metadata.
  - **`M3` (Axis 5):** `observationRecovery.ts:25,72` gates old subscriptions/cursors/pending wakes on `created_at < startedAt` / `last_sync_at < startedAt`. Backward or equal wall-clock restart silently skips `history_gap` (violates `D27`) and leaves pre-crash wakes drainable. Fix: capture pre-existing startup cohort behind the startup barrier + pass explicit startup provenance from scheduler/recovery.
  - **`M4` (Axis 5 — SQL guard DONE in `953fcb4b`, finish codec separation):** Keep opaque PR-watch keys reconciled purely by identity + receipt; decode bucket metadata only for rule-owned valid-JSON buckets.
  - **`M5` (Axis 5):** `observationExecution.ts:446` & `observationRecovery.ts:89` collapse all error receipts (including `configuration_unavailable`) into `denied_auth`, and startup recovery fails to restore execution refs on successful receipts. Fix: one shared receipt classifier separating `admitted` / `denied_auth` / known `failed` / `unknown`, restoring validated snapshot/attempt refs.
  - **`M6` (Axis 3×5):** `exodus.observation.subscribe` polls every 250ms with `Equal.equals`, emits only upserts (never removals when `ruleLifecycle.ts:65` deletes pending deliveries), and client `observation/state.ts:201` drops newer updates with older `updatedAt` timestamps. Fix: unify onto the `DomainProjectionStreamItem` protocol over `orchestration_events` (`aggregate_kind = 'exodus_observation'`, dedicated stream ID, commit-time appends across all observation writers including `workflows/stepServices.ts:157`, filter-membership & deletion handling, shared client follower, migrated `B13c` consumer).
- **Tier 2 — `PRE_B13_HIGH_ROI` (Surgical Low-Churn Cleanups):**
  - **`H1` (Axis 1):** Bind `BotService.listAvailableSkills` & client `selectAvailableSkillsForBot` to the Bot's selected `providerInstanceId` (matches runtime `resolveFrozenExecutionSkills`).
  - **`H2` (Axis 2):** Remove `PullRequestWatchReactor.ts:176` concrete `MainService` override so it uses wired `ObservationExecutionAdmission.main`.
  - **`H3` (Axis 2×4):** Remove duplicate `makeSegmentDispatch()` / `MainService.dispatch` (0 prod callers; update 4 tests + Main `updateModel` caller) and capture Room `Effect.context()` once in `CommandDispatch.ts:145`.
  - **`H4` (Axis 1×4):** Delete confirmed zero-consumer symbols: `ModelReadiness` (`contracts/exodus/states.ts:41`), `AnyProviderAdapterDriver` (`provider-core/adapterDriver.ts:37`), empty `MODEL_SLUG_ALIASES_BY_PROVIDER` + duplicate tail (`contracts/providers/model.ts:134`, `shared/usage/model.ts:507`), and pure pass-through wrappers in `exodus/bots/{botModelReadiness,botSkills}.ts` (preserving SQLite ops).
  - **`H5` (Axis 3):** Break the sole `client-runtime` value SCC (`state/projects.ts` ↔ `state/projectEntities.ts`) by extracting the cohesive predicate chain (`findProjectByPath` + `isScratchProject`) into a leaf module.
  - **`H6` (Axis 5):** Replace wall-clock coalesce/quota arithmetic (`observationExecution.ts:77,279`) with monotonic elapsed time paired with a boot token (`timing_generation`, `due_mono_ms`, `claim_generation`, `claimed_mono_ms` on `exodus_observation_deliveries`), while preserving civil instants for calendar schedules (`next_due_at`) and source-issued expiries.
- **Tier 3 — `PRE_F1_F0R` (Defer to `F0R` Structural Foundation Unless Option C Chosen):**
  - Extract `host/composition/runtimeLayer.ts` out of `orchestration-v2/runtimeLayer.ts`; split `exodus/dispatch/CommandDispatch.ts` from `exodus/admission/`; move Main execution into `exodus/main/` & `personaAccess.ts` → `exodus/authorization/`; selectively invert `EffectWorker` / `ProviderTurnStartService` / `EventSink` engine leaks; tighten mandatory `Effect.serviceOption` reads; expose `proveStrictForkCut` via selected adapter; reorganize `packages/client-runtime/src/` (`projects/`, `threads/`, `source-control/`, `providers/`, `automation/`, updating `metro.config.js` & direct test imports) and flatten single-file folders in `contracts/src/exodus/` & `exodus/`.
- **Tier 4 — `POST_F1_OR_KEEP` (Verified Sound):**
  - Keep `Pi` sole Phase 1 runtime, `ProviderDriverKind`, `ThreadForkService` native cut, `DisabledExperiencePort`, legacy `ProviderOptionSelections` decoder (settings/drafts/MCP callers), Side Chat (`POST_F1_ONLY` — active Web + Mobile callers), `SC-12` queue/hold semantics, Room reservation/receipt/reconciler fence, Worker `completionWake: "never"`, and W2B-5 stateless query RPCs (`richContent.{list,replay}`, `usage.query`, `lifecycle.{archiveImpact,deletionJob}`, `milestoneDeepLink.open`).

#### Pre-`B13b2` SQLite DDL Decisions (Recommended Option B)
1. **`orchestration_events`:** Reuse existing table, `sequence`, and `(aggregate_kind, stream_id, sequence)` index with an observation aggregate codec (zero new replay tables or second sequence allocator).
2. **`exodus_observation_deliveries`:** Add nullable paired columns `timing_generation TEXT`, `due_mono_ms INTEGER`, `claim_generation TEXT`, `claimed_mono_ms INTEGER` with nonnegative/paired CHECK constraints; stamp claim monotonic time on atomic transition to `unknown` (settlement never resets it).
3. **Coverage interval evidence (`D27`):** Add `exodus_observation_coverage_intervals (subscription_id, cursor_version, interval_ordinal, ...)` written atomically with `exodus_observation_cursors` so a proven `history_gap` is preserved alongside later `latest_snapshot` checkpoints even after event-log pruning.
4. **Reconciliation before Stage D:** Reconcile the 17 pre-existing `fa0e7ed2`/`B9` stale assertions in `runtimeLayer.test.ts` before the final serial `pnpm test` gate.

#### User Decision Gate Options
- **Option A (Minimum Correctness Before `B13b2`):** Land `M1–M6` using barrier-captured cohort, unified receipt mapping, and authoritative snapshot replacement (with removal handling) for `B13c`; defer elapsed-budget columns, interval-evidence table, unified replay stream, and Tier 2/3.
- **Option B (Recommended Before `B13b2`):** Land **Tier 1 (`M1–M6`) + Tier 2 (`H1–H6`) + Unified Observation Replay Protocol & Pre-`B13b2` DDL** (`orchestration_events` observation stream, `deliveries` monotonic budget columns, `exodus_observation_coverage_intervals`) across disjoint Waves `1A/1B/1C → 2A/2B`, then seal `B13b2` cleanly once; keep Tier 3 topology/directory overhaul in `F0R`.
- **Option C (Full Structural Overhaul Before B13 Seal):** Option B + Tier 3 backend composition/inversion + `client-runtime` / `exodus` directory reorganization before `B13e1..e5`.

---

## 4. Stage C — Auxiliary Deliverables & Deferred E2E

- **`B13c` (`apps/web/src/exodus/debug/`):** **LANDED & VERIFIED** (`455d0f99` → `3db5d1f7`, CSS fix `953fcb4b`) — dev-only debug inspector bar & details drawer, unit (`exodusDebugInspector.test.ts`) + Chromium browser (`ExodusDebugBar.browser.test.tsx` **3/3 PASS**).
- **`B13d` (`scripts/exodus/`):** **LANDED & UNIT-VERIFIED** (`9f86ba81` → `5416090c`) — WSL2 launcher, systemd template, isolated coexistence verifier (`verify-isolated-coexistence.test.ts` **8/8 PASS**; live host `strace`/launcher smoke deferred to Stage D).
- **`B13e1..e5` (4-journey + cross-domain real-Pi E2E suites):** _held until after Stage B2 decision & `B13b2` DDL squash_.

---

## 5. Stage D — Serial `pnpm` Verification Gate & `S01–S36` Closure

- **Current Execution Mode:** Full Wave 2B-a / `B13c` / `B13d` `pnpm` verification batch completed & committed (`953fcb4b`). Returned to **static review & edit mode** (no further `pnpm`/`vp` runs until user confirms Stage B2 scope & next verification window).
