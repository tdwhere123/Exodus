# B13 Deep Audit, Dual-Track Purge, Upfront Architecture Optimization & Backend Closure Ledger

Single consolidated living review and execution document for **B13**, following `do-it-audit` (`Map before judging` → `Files / Layers / End-to-End Chains` coverage → `Fresh Independent Causal Synthesis`) split into **Stage A (Purge & Dual-Track Elimination First)** → **Stage B (Deep Architecture & Core Algorithm Audit + Upfront Optimization on the Clean Baseline)** → **Stage C (`B13c` Debug Bar, `B13d` WSL2 Launcher, `B13e1..e5` 4-Journey + Cross-Domain E2E)** → **Stage D (Single-SHA Serial Full Gate & `S01–S36` Closure)**.

---

## 0. Baseline Revision, Scope & System Map

- **Baseline SHA at B13 start**: `a4e31bd7` (all cards `B0–B4`, `B4R1–B4R4`, `B14`, `B5–B12` sealed on local `main`; working tree clean; `pnpm check:structure`: `7,008` code files across `28` workspaces, `errors=0 staleRatchets=0`).
- **In Scope**:
  - Backend & shared runtime: `apps/server/src/**`, `packages/contracts/src/**`, `packages/shared/src/**`, `packages/client-runtime/src/**`, `packages/provider-pi/src/**`, `packages/provider-core/src/**`, `scripts/ci/repository-structure-policy.json`, `apps/server/src/persistence/Migrations/**`.
  - Pre-existing baseline drift items to resolve in Stage A: `apps/web/src/components/settings/ProviderSettingsForm.tsx` (stale 200,000-token copy / `pnpm i18n:check`), `DelegatedChildTerminalRetry.test.ts:582`, `AgentContextBudget.test.ts`.
  - Stage C deliverables: `B13c` thin dev debug inspector bar (`apps/web/`), `B13d` WSL2 standalone launcher + isolated coexistence script, `B13e1..e5` modular 4-journey + cross-domain real-Pi E2E suites.
- **Explicitly Out of Scope (Preserved / Deferred)**:
  - Preserved peripheral packages per `.do-it/plans/backlog.md §1.1` (`source-control-*`, `issue-tracker-linear`, `secret-provider-onepassword`, `ssh`, `tailscale`, `desktop`, `mobile`, `device`, `speech`, `preview`, `workflows`) — must remain intact and compiling.
  - Formal personal agent product UI & `apps/web` redesign (`F0`/`F0R`/`F1`/`F2`).
  - Phase 2 Alaya implementation (keep `DisabledExperiencePort` & stable source identities).

### 0.1 Maintained Backend Inventory (Non-Test `.ts` Files at `a4e31bd7`)

| Subsystem                             | Non-test `.ts` files | Role / Authority                                                                                                                                                                                                                              |
| ------------------------------------- | -------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/orchestration-v2/`   |                  179 | Core runtime engine, 12-rank DAG, outbox, projection store, sessions, continuity, reactions                                                                                                                                                   |
| `apps/server/src/exodus/`             |                  136 | Exodus domain authorities (bots, main, segments, chapters, handoff, timeline, rooms, work, fork, sources, rich-content, observation, tool-policy, usage, notifications, lifecycle, recovery, admission, authorization, context, persona, mcp) |
| `apps/server/src/mcp/`                |                   64 | MCP HTTP server, session registry, tool exposure, toolkits                                                                                                                                                                                    |
| `packages/provider-core/src/server/`  |                   42 | Provider contracts, subagent projection, sessions, usage                                                                                                                                                                                      |
| `packages/client-runtime/src/exodus/` |                   30 | Sole client-side Exodus state/projection selectors & command envelopes                                                                                                                                                                        |
| `packages/provider-pi/src/server/`    |                   28 | Sole pinned Pi `1.6.0` runtime adapter, session tree, MCP extension, transport guard, tool ceiling                                                                                                                                            |
| `packages/contracts/src/exodus/`      |                   26 | Effect/Schema contracts for all Exodus domains                                                                                                                                                                                                |
| `apps/server/src/pullRequest/`        |                   24 | PR shared observation, read cache, mutation coordinator, watch delivery                                                                                                                                                                       |
| `apps/server/src/workflows/`          |                   17 | Dormant workflow runtime, engine, forge auth, agent admission                                                                                                                                                                                 |
| `apps/server/src/ws/`                 |                   15 | Thin WebSocket RPC host & handlers                                                                                                                                                                                                            |
| `apps/server/src/persistence/`        |                   13 | SQLite migrations `001–012` + event store                                                                                                                                                                                                     |
| `apps/server/src/host/`               |                   11 | Server bootstrap, 5-step startup, lifecycle                                                                                                                                                                                                   |
| `apps/server/src/scheduledTasks/`     |                   10 | Keyset-paged scheduler, webhook observation, delivery log                                                                                                                                                                                     |

### 0.2 Critical End-to-End Chains to Trace (One Reader Per Full Chain)

1. **Chain 1 — Identity, Admission, Send Barrier & Persona/Context**: WS/Command entry → `CommandAdmission` / `CommandDispatch` → `ExecutionSnapshot` freeze → `SourceAuthorization` / `ContextAssembler` / `PersonaDocuments` → Pi preload transport guard & MCP ceiling → settlement.
2. **Chain 2 — Main, Segments, Pi Idle Compaction, Strict Fork & Timeline**: `MainService` / `SegmentService` / `IdleCompactionService` / `ForkService` → `ThreadForkService` / `sessionTree.ts` / `ContextHandoffDelivery` / `handoffService` → `TimelineQuery` / `ProjectionStream` / `client-runtime`.
3. **Chain 3 — Room Collaboration & Worker Isolation**: `roomAdmission` / `roomDelivery` / `EffectWorker` (`dispatchRoomDelivery`) / `roomEventObserver` / `roomWorkerDisclosure` / `WorkService` / `workReconciler` / `completionWake: "never"` → `client-runtime`.
4. **Chain 4 — Rich Content, Assets & Environment Observation / Scheduled / PR / Workflows / Usage**: `exodus_ui` MCP & `RichContentService` / `HtmlRender` / `AssetAccess` / `ScheduledTaskService` / `PullRequestSharedObservation` / `PullRequestWatchReactor` / `WorkflowRuntime` / `WorkflowForge` / `WorkflowAgents` / `UsageAttribution` / `McpToolExposure` + `mcpExtensionSource`.
5. **Chain 5 — Lifecycle, 5-Step Startup Barriers, Recovery & Idle Pi Pool**: `LifecycleService` (`archive` / `restore` / `permanentDelete` 8-step cleanup) → `StartupBarrierRegistry` → `ExodusRecoveryService` → `ProviderRuntimeRecoveryService` / `EffectOutbox` → `ProviderSessionManager` + `idleSessionPool`.

---

## 1. Stage A — Purge & Dual-Track Elimination (Wave 1A Audit → Independent Synthesis → Wave 1B Purge)

### 1.1 Wave 1A Multi-Reader Purge & Dual-Track Audit (Read-Only Fan-Out)

_(Assigned across: `antigravity/gemini-4-neon high`, `grok/grok-4.6 xhigh`, `antigravity/gemini-4-hydrogen high`, `codex/gpt-6.2-sol high` — results appended below on completion.)_

- **Reader 1 (`antigravity/gemini-4-neon high`) — Orchestration-v2, Main/Segments/Fork/Room/Worker Dual-Track & Legacy Branch Audit**: _pending_
- **Reader 2 (`grok/grok-4.6 xhigh`) — ScheduledTasks, PR, Workflows, MCP, WS, Usage & Dead-Code / Stale-Test / T3-Copy / Ratchet Audit**: _pending_
- **Reader 3 (`antigravity/gemini-4-hydrogen high`) — `apps/server/src/exodus/`, `packages/contracts/src/exodus/`, `packages/client-runtime/src/exodus/`, `packages/provider-pi/` Redundancy, Wrappers & Contract-Surface Audit**: _pending_

### 1.2 Stage A Fresh Independent Causal Synthesis (`codex/gpt-6.2-astra xhigh`)

_(Pending Wave 1A completion.)_

### 1.3 Wave 1B Purge Execution Log

_(Pending Stage A synthesis.)_

---

## 2. Stage B — Deep Architecture & Core Algorithm Audit + Upfront Pre-`F0R`/`F1` Optimization (Wave 2A → Independent Synthesis → Wave 2B)

### 2.1 Wave 2A Deep Chain & Core Algorithm Audit (On Clean Post-Purge Baseline)

_(Pending Stage A completion.)_

### 2.2 Stage B Fresh Independent Causal Synthesis

_(Pending Wave 2A completion.)_

### 2.3 Wave 2B Core Simplification, Upfront Architecture Optimization, Final DDL Squash & Ratchet Contraction

_(Pending Stage B synthesis.)_

---

## 3. Stage C — `B13c` Debug Bar, `B13d` WSL2 Standalone Launcher & `B13e1..e5` Modular 4-Journey E2E

_(Pending Stage B completion.)_

---

## 4. Stage D — Final Single-SHA Serial Full Verification Gate & `S01–S36` Closure

_(Pending Stage C completion.)_
