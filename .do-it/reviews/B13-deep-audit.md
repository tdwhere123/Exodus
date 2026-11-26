# B13 Consolidated Audit, Remediation Crosswalk & Closure Ledger

Canonical execution & remediation ledger for **B13** (paired with [B13-architecture-decisions.md](B13-architecture-decisions.md), which holds the frozen 7-pillar architecture, enforcement matrix, four contract deltas, closed Pre-`W4` DDL table, and temporary native legacy removal gates).

- **B13 Baseline SHA:** `20b578cd` (`B11` code `a4e31bd7`, docs `20b578cd`).
- **Locked Plan SHA & Scope:** `d925aaef` — **Option C + `Q06` Approved** (all product decisions locked; `W0` ready; `W1–W8` pending). Former temporary review `Exodus_backend_architecture_review_2026-11-26_d925aaef.md` has been cross-verified against `d925aaef`, fully integrated below (`G-R01–R13`) and in [B13-architecture-decisions.md](B13-architecture-decisions.md), and retired.
- **Preserved Out-of-Scope Boundaries:** formal product UI (`F0R`/`F1`/`F2`), new external connectors (`backlog §3`), Phase 2 Alaya memory/recall (`DisabledExperiencePort` retained), and new OS sandbox / ML or GPU cluster scheduler. `Q06` peripheral touches are bounded to `apps/mobile/metro.config.js`, test setup/mobile fixture consumers, `B13c` debug subscriber migration, and web cleanup of dead `legacyThreadMigration`.

---

## 1. Historical Completed Baselines (Attributed Strictly to Original SHAs)

### 1.1 Stage A — Purge & Dual-Track Elimination (`DONE`, `bf4ba695` / `e38b1ab6`, −4,687 net LOC)

| Slice | Model | Commit → Merge | Net Diff | Key Outcomes |
| --- | --- | --- | --- | --- |
| `W1B-1` | `gemini-4-hydrogen xhigh` | `c327e67f` → `2e8d23db` | 75 files, **−1,989** | Deleted Claude `workflow-files/`, `NativeChildWorkQuery`, `exodus_workflow_stop`, Codex `/feedback`, unavailable managed-install endpoints/atoms, unused `cloneRepository`; rebound mobile `SubagentStopButton`. |
| `W1B-2` | `gpt-6.2-sol high` | `3219ab1c` → `0a93a8c2` | 33 files, **−715** | Deleted `Orchestrator.migration.test.ts` & unreachable `v1_import`/`prepareLegacyImport`; fixed `DelegatedChildTerminalRetry` (`queuePause.hold`) & `observation.test.ts`. |
| `W1B-3` | `gpt-6.2-sol high` | `8cffb3b6` → `ebec51ae` | 33 files, **−704** | Retired non-Pi manifest rows, ACP/Claude wrappers/errors, startup subagent SQL; unified Pi-local `exodus*` identifiers/copy. |
| `W1B-4` | `grok-4.6 xhigh` | `a8bee47a` → `8d739b07` | 52 files, **−239** | Deleted shadow `ChapterAnchor`, 3 persona aliases, 8 duplicate dispatch wrappers, `exodus/mcp/index.ts`, `PersonaViews.ts`; moved `usageTestFormats.ts` to `testUtils/`. |
| `W1B-5` | `grok-4.6 xhigh` | `854ccd87` → `bf4ba695` | 35 files, **−1,040** | Dropped zero-consumer `v1_import`/`importedNativeSession` contracts; regenerated web/mobile i18n; re-measured `agentContextBudget.json` (`65922`); tightened 13 structure ratchets. |

**Stage A Serial Gate (`bf4ba695`):** `typecheck` 28/28, `lint` 0, `check:structure` PASS (`6,989` files, 0 stale ratchets), `knip` 0/0, `i18n` PASS, `build` 6/6, isolated Pi 5/5 files (142 tests).

### 1.2 Stage B Wave 2B-a & Auxiliary Deliverables (`DONE`, Verified at `953fcb4b`)

| Slice | Model | Commit → Merge | Key Resolutions & Historical Gate |
| --- | --- | --- | --- |
| `W2B-1` | `gpt-6.2-sol high` | `c090c340` → `de37939b` | Explicit `heldQueueDispositions`, pre-dispatch `requestReservation.ts`, deterministic projection order & `workResultPublication.ts` — **PASS** (56/56, incl. Pi + SIGKILL). |
| `W2B-2` | `gpt-6.2-sol high` | `602c6127` → `ac0d3cfb` | Transactional `RichContentService.createView` & `BotService.batchCreateBots`, dropped `authorizeCallerReadFallback`, canonical SHA-256 digest — **PASS** (38/38). |
| `W2B-3` | `grok-4.6 xhigh` | `0e10e38a` → `a9371d05` (+ `953fcb4b`) | `unknown` PR-watch recovery + `json_valid(coalesce_key)` SQL guard (`953fcb4b`), `PullRequestSharedObservation` wiring, monotonic `idleSeq` — **PASS** (11/11 suites, 311/311). |
| `W2B-4` | `gpt-6.2-sol high` | `c3eb0e64` → `3f165296` | Reject unsafe handoff bindings, atomic `orchestration_events` bring-back, decomposed `provider-pi/adapter.ts` (2,781 → 347 LOC + 10 modules) — **PASS** (11/11 suites, 328/328). |
| `W2B-5` | `gemini-4-hydrogen xhigh` | `a5f62636` → `58f57046` (+ `f279b823`) | `MilestoneDeepLink`, Main `pointer.version`, dropped 10-service Room fallback, wired 8 Exodus WS RPCs, `@exodus/shared/exodus*`; dropped 5 unused invoker wrappers — **PASS** (50/50 suites, 303/303). |
| `W2B-6` | `grok-4.6 xhigh` | `06a5b8c0` → `98fe0e91` | Split awareness SQL from shell `COUNT(*)`, cross-instance `queue_after_active`, `SC-12` wake/switch deadlock fix — **PASS** (5/5 suites 142/142 + `PiReplayFixtures` 8/8 + `ProviderSwitch`). |
| `B13c` | `gemini-4-hydrogen xhigh` | `455d0f99` → `3db5d1f7` (+ `953fcb4b`) | Dev-only debug inspector (`apps/web/src/exodus/debug/`); unit + Chromium `ExodusDebugBar.browser.test.tsx` **3/3 PASS**. |
| `B13d` | `grok-4.6 xhigh` | `9f86ba81` → `5416090c` | WSL2 launcher, systemd unit & isolated coexistence verifier (`verify-isolated-coexistence.test.ts` **8/8 PASS**; live host `strace`/launcher smoke deferred to `W8`). |

- **Historical Static Gate (`953fcb4b`):** `check:structure` PASS (`7,029` files / 28 workspaces, 0 errors/stale ratchets), `i18n:check` PASS, `typecheck` 28/28 PASS, `lint` 0 errors, `knip` 0/0. PR-watch `#3` cache bleed fixed via `Layer.fresh(PullRequestSharedObservation.layer)`.
- **Historical Legacy Failures (`runtimeLayer.test.ts`):** 17 pre-existing failures from B12 (`fa0e7ed2`) / B9 — forensically re-classified individually as **`Q-R01–R17`** below (superseding the earlier blanket "stale tests" description).

---

## 2. Locked Option C + First-Principles + Physical Resource Remediation Crosswalk (`W0–W8`)

Supersedes earlier Stage B2 "Option B / awaiting approval" and Main-parking proposals. Architecture, enforcement boundaries, four contract deltas, and the closed Pre-`W4` DDL contract live in [B13-architecture-decisions.md](B13-architecture-decisions.md).

### 2.1 Deduplicated Finding Registry (`W1–W7` Obligations)

| Set | IDs | Wave | Closure Obligation (All `PENDING` / `NOT_VERIFIED` Until Final SHA) |
| --- | --- | --- | --- |
| **Core Correctness (`M1–M6`)** | `M1`, `M2` | `W1c` | Single shared pure resolver returns canonical `provider/id` slug & effective effort (rejects both Pi placeholders; distinguishes known non-reasoning from missing metadata), frozen identically across Main/Room/Fork/Work. |
| | `M3`, `M4`, `M5` | `W2a/W2b` | Capture pre-scheduler startup cohort behind barrier (`M3`, zero wall-clock `< startedAt` gate); separate opaque PR keys from structured rule keys (`M4` codec finish); shared receipt classifier distinguishing `admitted`/`denied_auth`/known `failed`/`unknown` and restoring validated snapshot/attempt refs (`M5`). |
| | `M6` | `W1b/W2b` | Unify `exodus.observation.subscribe` onto `orchestration_events` (`aggregate_kind = 'exodus_observation'`, dedicated stream/cursor, commit-time appends, removals/scope exits/resnapshot, shared `client-runtime` follower, migrated `B13c` consumer; retire 250ms polling). |
| **Observation & Automation (`B01–B17`)** | `B01`, `B03`, `B16` | `W2a/W2b` | `B01` commit PR baseline & fact/durable obligation atomically; `B03` append durable `exodus_observation_coverage_intervals` with cursor CAS (preserve `history_gap` past `latest_snapshot`/pruning); `B16` emit delivery removals & scope exits. |
| | `B02/04/07/11/17` | *RETIRED* | **Retired** Main-specific `suppressed_paused`, `releaseGate`, `observationDisposition`, Main pause anchors, and parallel Observation Attempt (zero background dispatch into Main; Automation uses its own pause & `WorkAttempt`). |
| | `B05/06/08/12–15`, `B09–10` | `W1a/W1b/W2a/W2b` | Transfer `B05/06/08/12–15` to Automation live-grant admission, original receipts, true non-user provenance, sealed membership/per-member expiry, grant-wide quota, lifecycle & immutable destination; keep `B09–10` as versioned native queue controls (`main.resumeQueue` / `main.clearQueue`, zero observation coupling). |
| **GPT-6-Pro (`G-R01–R13`)** | `G-R01–R04` | `W1b/W2a` | `01` true Work origin union (`user`/`bot`/`automation`/`workflow_step`) & nullable detached binding/delivery FK (no fake user message or hijacked parent Run); `02` PR baseline+fact atomic commit; `03` decouple collection lifetime from wake budget; `04` replace parked-Main cases with zero-Main, same-key uncertainty & Automation pause races. |
| | `G-R05–R08` | `W1a/W1b/W2b` | `05` pre-action `requestReservation` on Main controls before native dispatch; `06` self-contained `result_proof_json` on `orchestration_command_receipts` surviving 24h event pruning; `07` remove competing Room client FSM veto (server authoritative incl. `native_accepted → rejected`; protocol mismatch triggers resync, never silent drop+cursor advance); `08` bounded Wake headers, paginated history, Bot-target filtering incl. ruleless PR deliveries, shared `client-runtime` subscription composition. |
| | `G-R09–R13` | `W1b/W1c/W3` | `09` canonical effective model/effort + scoped Skills freshness (`unloaded`/`failed`/`empty`/`stale`/`fresh`); `10` civil vs paired monotonic vs sequence/coverage separation; `11` machine-readable outbox `outcome_code` + exhaustive recovery map; `12` per-field adoption provenance (`requested`/`resolved`/`host_enforced`/`provider_observed`/`unknown`) & non-array `get_commands` error preservation; `13` narrow Persona SQL tx with publication/GC exclusion, orphan recovery & paged history. |
| **Deep Safety & Stop (`D-A01–A06`)** | `D-A01–A04` | `W1c/W2a` | `01` keep late-start root turn ownership unresolved on read failure & reconcile under thread lock without needing a second event; `02` preserve distinct `403` refusal vs `5xx` auth-store failure on Pi send barrier (both block send); `03` separate shared collection from formal & raw Stop; `04` `registry.ts` owns durable credentials/route while `supervisor.ts` owns live rotation/retry/lease check. |
| | `D-A05–A06` | `W1a` | `05` shared binding-scoped `Q04` executability & bounded FIFO selector; `06` exclude D22-held threads from recovery candidates and recheck hold + exact request/Run/reset under command lock. |
| **Perf, Errors & Transports (`C01–C14`)** | `C01–C07` | `W3` | `01` preserve `EventSink` commit-to-publish ordering under stall/rollback/interruption; `02` replace unbounded `botLocks` map with reference-counted `KeyedLock` (short mutation only, no Bot execution lock); `03` batch distinct thread touches preserving individual timestamps; `04` batch fact writes preserving duplicate no-op/CAS/per-occurrence source; `05` cache proven MCP capability presence/absence only (never failures); `06` validate both outbox timestamps at decode & unblock lane on terminal bad row; `07` typed persisted-row integrity errors (Persona/Work/Room/caller). |
| | `C08–C14` | `W3` | `08` distinguish missing/unreadable/digest/SQL error on handoff; `09` defer scope work on failed project enumeration; `10` unreadable Pi header cannot prove cwd match; `11` preserve completed steps & created PR identity on partial PR mutation; `12` inject required registry/WS/freeze deps & validate Worker snapshot; `13` move launch/shell/attachment-partial-IO/persona-provenance orchestration to domain owners; `14` preserve rich-action conflicts & typed preview snapshot persistence. |
| **High-ROI Cleanups (`H1–H6`)** | `H1–H6` | `W1c/W2a/W3` | `H1` frozen provider instance for Skills; `H2` delete reactor concrete `MainService` override & protected-Main send; `H3` single segment dispatcher (incl. `updateModel` & Room context); `H4` remove verified dead aliases/wrappers (`ModelReadiness`, `AnyProviderAdapterDriver`, empty alias map, pure pass-throughs) after migration; `H5` break `projects`↔`projectEntities` value cycle at shared predicates; `H6` paired monotonic elapsed budgets (`timing_generation`/`claim_generation`) with conservative restart quota. |
| **Locked New Contracts** | `P-RES`, `P-GRT`, `P-PRV`, `P-LEG` | `W1b/W1c/W2a/W2b` | `P-RES` Host Environment Perception & Atomic Physical Resource Admission (`HostResources` + broker + managed Pi bash/script launchers + Linux scope lifecycle + wait projection); `P-GRT` 5-axis Persistent Execution Grants + trusted approval + causal recursion guard; `P-PRV` minimal `user_private` 3-authority disclosure loop (human principal + 3-point Worker check + projectless zero-repo-probe); `P-LEG` Temporary Native Coding-Thread Legacy Registry isolation fence. |
| **Option C Topology & `src/`→`test/` (`D01–D16`)** | `D01–D16`, `Q06` | `W0/W4/W5/W6` | `D01–06` 6-workspace `996`-path `src/`→`test/<domain>/` mirror (`server 588`, `client-runtime 203`, `shared 121`, `contracts 44`, `provider-core 22`, `provider-pi 18`), dual-layout discovery/tsconfigs/selectors/CI/ignores/exports/path-sensitive assets; `D07–10` `host/composition/runtimeLayer.ts` + typed `EventSink` transaction participants, `exodus/` (`dispatch`/`admission`/`main`/`authorization`), `client-runtime/` domains (`projects`/`threads`/`source-control`/`providers`/`automation`/`connection`), flattened `contracts/`; `D11` split `runtimeLayer.test.ts` by 14 `it.layer` groups; `D12–D15` bounded monolith splits (`ProviderSessionManager` release reconciliation, `ProviderTurnStart`/`RunExecution` acquisition & routing, `ThreadLaunch`/`ScheduledTask` prep & occurrence execution, client `server.ts` reconnect + dead `legacyThreadMigration` cleanup); `D16` preserve cohesive owners (`storageCleanup` lease, `EnvironmentAuth` trust lock, PR reconciliation, send/wait/restore, Side Chat, strict Fork proof, Room receipts, `DisabledExperiencePort`). |

### 2.2 Individual Resolution Ledger for `runtimeLayer.test.ts` 17 Historical Failures (`Q-R01–R17`, Owned by `W1a`)

| Case | Source Line | Verdict & Required Disposition |
| --- | ---: | --- |
| `Q-R01` | 1857, 1984 | **Mixed:** completion alone does NOT prove steer consumption. Preserve unread follow-up recovery, give consumed-steer variant genuine consumption evidence, fix `deliveryIntent: "restart"` on `starting` Run, and requeue before draining. |
| `Q-R02` | 2671, 2802 | **Stale test:** identical resolved async answer with new command ID is idempotent success; conflicting answer refuses; assert one committed answer. |
| `Q-R03` | 5487, 5595 | **Stale release setup:** busy multi-PR watch after unwatching #12 & `run.interrupt` must assert zero starts under hold, then explicitly resume before asserting only #13/#14 run (keep idle sibling). |
| `Q-R04` | 9198 | **Planner defect:** plain agent tick passes proven failure-held rows; completion releases unattended row while user held row stays held. |
| `Q-R05` | 9271 | **Planner defect + worktree guard:** preserve both phases — tick starts *before* `worktreePath` clear; after clear, unresolved setup blocks release. |
| `Q-R06` | 9321 | **Planner defect:** prepared worktree & selected project checkout allow eligible later row past failure-held rows; retain explicit-resume sibling & missing-worktree denial. |
| `Q-R07` / `Q-R08` | 9555, 9645/9677 | **Provider-limit liveness defect (2 variants):** live `usageLimitHoldsQueue` can return before `queueHeld` is set. Prove healthy provider switch passes limited row while frozen selection stays intact, testing both **limit-reset** (`07`) and **user-resume** (`08`) variants independently. |
| `Q-R09` | 10466, 10514 | **Stale D22 assertion:** `continue` without disposition refuses without mutation; matching `resume_then_send` preserves older runnable prompts before the new prompt. |
| `Q-R10` | 11194 | **Planner defect:** provider wake passes startup row hold; second wake queues beside active work; real binding-wide D22 Stop blocks all three. |
| `Q-R11` | 11782, 11850 | **Stale edit assertion:** schema-bearing queued Run refuses both plain-text edits with unchanged revision/text/schema; test plain-text edit success in separate fixture. |
| `Q-R12` / `Q-R13` | 13094, 13152/13231 | **Planner defect (interrupted & usage-limit variants):** manual continuation behind row-local `queueHeld` validates source Run & latest attempt and starts once; add binding-wide D22 Stop negative countercase. |
| `Q-R14` | 13385, 13935 | **Planner defect:** prove legal continuation actually started before completion; on resume, rebase held row via native ordinal owner. |
| `Q-R15`–`Q-R17` | 13713, 13469/13520 | **Stale rearm expectation + `D-A06` recovery defect:** Stop disarms recovery; metadata rearm never lifts D22 hold; Stop-after-arm (`15`), Stop-before-arm (`16`), and mismatched recovery window (`17`) independently verify request/Run/reset identity and hold under command lock. |

---

## 3. Locked Wave Execution Tracker (`W0–W8`)

```text
Doc Convergence (DONE) → W0 → (W1a ∥ W1b ∥ W1c) → W2a → W2b → W3 → W4 (B13b2) → W5 (Option C + 996 moves) → W6 (suite split) → W7 (B13e1–e5 + 6 Resource Scenarios) → W8 (Single-SHA Serial Stage D + S01–S36)
```

| Wave | Status | Owner | Blocking Gate / Exit Criteria |
| --- | --- | --- | --- |
| `W0` | `READY` | Coordinator | Dual-layout discovery/tsconfigs/selectors/CI/ignores + `996`-path manifest + expanded `Q-R01–R17` list + host coverage matrix. |
| `W1a` | `PENDING` | Queue/Control | Unified `Q04` predicate, `Q-R01–R17`, `D-A05/06`, `G-R05` pre-action reservation, versioned native queue controls (`B09–10`). |
| `W1b` | `PENDING` | Contracts/Persistence | Freeze closed Pre-`W4` DDL interim migrations, Automation/Grant/Disclosure/Work/Receipt/Outbox/Diagnostic contracts & codecs. |
| `W1c` | `PENDING` | Runtime/Host Process | `M1/M2/H1/G-R09/G-R12`, `D-A01/02/04`, `RunExecutionService`, managed Pi bash, `HostResources`, physical admission broker & `AgentScope`. |
| `W2a` | `PENDING` | Producers/Admission | `B01`/`G-R02`, `G-R03`, Bot scheduling→Automation migration, `G-R01` detached Worker, deterministic drain, recursion guard, remove Main wakes (`H2`). |
| `W2b` | `PENDING` | Recovery + Projection | `M3/M4/M5/H6/G-R10`, 3-point `user_private` disclosure, resource startup reconciliation, `M6`/`G-R08` unified replay, `G-R07` Room reducer, shared `client-runtime` follower & `B13c`. |
| `W3` | `PENDING` | Integrated Behavior | `EventSink` typed tx participants, `G-R13` Persona tx narrowing, `C01–C14`/`H3–H5`, audit all managed launchers, `EXPLAIN QUERY PLAN` for `DB09/10/13`. |
| `W4` | `PENDING` | Persistence Only | Single-owner `B13b2` 3-file squash (`001_EngineBaselineV2`, `002_WorkflowsBaseline`, `003_ExodusBaseline`), `W3→W4` normalized `sqlite_master` parity + named deltas + old-catalog guard + FK/triggers. |
| `W5` | `PENDING` | Option C Move Train | Final `host/composition/runtimeLayer.ts`, `exodus/`, `client-runtime/`, `contracts/` layout + direct `996`-path `src/`→`test/<domain>/` mirror + `Q06` Metro/setup/web updates. |
| `W6` | `PENDING` | Suite & Monoliths | Split `runtimeLayer.test.ts` (14 groups), finish `D12–D15` monolith splits, reconcile all `996` original paths + discovery/shard unions + structure ratchet contraction. |
| `W7` | `PENDING` | E2E Journeys | `B13e1→e5` + **6 Physical-Resource Scenarios** (1: cross-project contention; 2: watermark & auto-resume; 3: descendant/cgroup lifetime & OOM vs SIGKILL; 4: cancel/crash/multi-server/quarantine; 5: FIFO & lightweight isolation; 6: degraded capability & truthful projection) + `G-§9`. |
| `W8` | `PENDING` | Coordinator + Gate | Single final SHA serial `vp i --frozen-lockfile`, `build`, `typecheck`, `lint`, `check:structure`, `knip:check`, `i18n:check`, full `pnpm test`, live `B13d` coexistence, `S01–S36` (incl. extended `S13/14/23–26/29–33`). |

---

## 4. Verification Status Notice (`NOT_VERIFIED`)

- Current mode is **strict static convergence & planning** (`HEAD` pinned to `d925aaef` prior to doc commit). All `W0–W8` implementation work, `Q-R01–R17` runtime reruns, `W4` catalog equivalence, query plans, the 6 host physical-resource scenarios, `B13e1–e5`, live `B13d` coexistence, and Stage D `S01–S36` remain **`NOT_VERIFIED`** until the authorized execution & verification window.
