# Completed Exodus v1 cards

This directory holds completed implementation slices and closed technical investigations for
Exodus v1. Moving a card here records verified delivery of that card's bounded scope;
[the active plan](../README.md) continues to own overall v1 constraints, authorization, and
end-to-end closeout criteria.

- [E00 — pinned native baseline and shared contracts](E00-baseline-and-shared-contracts.md)
  — accepted on `2026-11-16`; real native browser/Slot, Host lifecycle and
  confined source-build recovery verified. This is not whole-product acceptance.
- [E01 — Host, Bot identity, Session binding and queue control](E01-host-bot-session-and-queue.md)
  — accepted on `2026-11-16`; main-checkout build/check and 80 provider-free tests
  verify native execution, recovery, authorization and private lifecycle boundaries.
  E02 and all later cards remain paused; this authorized implementation round is complete.
- [E00/E01 — scoped review and repair acceptance](native-baseline-review.md)
  — accepted on `2026-11-16`; confirmed isolation, authority, recovery, lifecycle and
  projection findings repaired; independently rebuilt native artifacts and combined
  main checks pass 213 provider-free tests. Explicit unverified seams remain recorded.
- [E02 — background work, Worker/Fork isolation, ActionRequired, recovery & routines](E02-background-work-worker-fork-and-recovery.md)
  — accepted on `2026-11-20`; pinned DSH `0.2.2-rc.3` (148 exact-source artifacts, zero
  new DSH core patches), WorkItem/Attempt CAS & lineage retry budget, reciprocal
  workspace write leases, ephemeral Worker Preset & same-identity Fork provenance,
  unified ActionRequired, abrupt-exit crash recovery, controlled Routines (Migration 7),
  and complete permanent-delete privacy scrubbing verified across 35 files / 305
  provider-free confined tests.
- [E03 — Room multi-Bot collaboration, streaming projection & fail-closed context sync](E03-room-collaboration-and-context-sync.md)
  — current phase accepted on `2026-11-20` (**3.4 live E04 joint acceptance remains
  deferred to late E04**); Room membership & SQLite-enforced Coordinator invariants,
  Room archive/restore (permanent Room delete deferred post-v1), authoritative typed
  `@Bot`/`@file` routing & fail-closed invalid-chip refusal, atomic 1-to-K Outbox
  delivery & native Inbox cancellation/reconciliation, trusted Coordinator delegation
  depth/budget caps, monotonic streaming projection & coupled `(version, isFinal)` read
  state, per-recipient Room Context usage, §6.1 candidate/summary/consumption &
  fail-closed `ContextAuthorizationPort` boundary, and Bot lifecycle Room wiring
  (`room_coordinator`, `room_pending_delivery`, `room_shared_tombstone`) verified across
  41 files / 362 provider-free confined tests. **STOP reached after E03.**
- [E05 — Mint Mist visual tokens, micro-weather orbs, 3-column shell, left rail & onboarding/import UI](E05-visual-tokens-shell-nav-and-onboarding.md)
  — frontend phase accepted on `2026-11-21` (**Alaya import/memory real wiring remains
  deferred to late E04**); Mint Mist semantic tokens (zero raw colors outside `tokens.css`),
  offline OFL fonts + GFS Didot wordmark attribution in `NOTICE`, diagonal matte oil-painting
  micro-weather Bot/Worker/Room orbs, 3-column responsive shell (`48px` unified chrome baseline),
  GFS Didot `Exodus` art wordmark + frameless `48px` primary hero + soft unread pills + minimal
  2-item footer, Center `640px` reading stream + left hidden-branch frosted spine rail + Liquid
  Glass floating Composer (`22px` radius, attached run strip, `16px` Context Ring, IME safety),
  zero-redundancy `272px` Companion Card with live active-left Connector Dock + `440px` Right
  IDE Workbench (`文件`/`预览`/`更改`), 4-tab Personal Center shell, onboarding/batch creation
  card, and import wizard UI verified via confined `pnpm build && TMPDIR=/tmp pnpm check` and
  post-build Opus 5.5 visual critique + polish pass.
- [E06 — center 4 views, Composer queue/steer/reconcile, Room multi-delivery, live work tracks & IDE dedup](E06-chat-composer-right-panel-and-work-lanes.md)
  — frontend phase accepted on `2026-11-21` (**Alaya memory/context real wiring and E03 3.4
  joint acceptance remain deferred to late E04**); exposed Exodus-owned `QueueSnapshot.activeTurn`
  and `bot_fork` `SendCommand.executionOverride` (zero DSH core patches), wired live `useHostSnapshot`
  event feed, DSH `exodusTranscript` live projection, receipt-gated `session-send-controller`
  (queue/edit/stale-conflict/remove/Steer/Stop-keepInbox/lost-receipt reconcile/CJK IME guard),
  exact `branch-origin` scroll+draft restoration, read-only Worker supplement routing by
  `originBindingId`, Room per-`deliveryId` cancel & per-member Stop with bottom-pin follow scroll,
  live `WorkItem`/`Attempt`/`ActionRequired` persistence across reload, Room focus right-side
  isolation, and 5-part IDE preview deduplication without mutating Composer `cwd`. Verified across
  real `ExodusHost` + `DSH Connection RPC` + Chromium E2E suites and full confined `pnpm build &&
  TMPDIR=/tmp pnpm check`.
- [E07 — controlled rich UI whitelist, quote-and-continue, memory popover & Context ring](E07-controlled-rich-ui-and-context-memory-surfaces.md)
  — frontend + Host phase accepted on `2026-11-21` (**Alaya live memory/delivery evidence, PTC
  `callId`/`presentationMeta` parity, and DSH `ContextMeter` slot remain `NOT_VERIFIED` or deferred
  to late E04**); shipped `exodus_ui` Host tool + SQLite migration 12 + workspace-contained realpath
  dataset resolver/pager + frozen author-bound `richUiSubmit`/`richUiReconcile` with private Room
  delivery (`acceptPrivateMemberDelivery`) & restricted turn projection suppression, pure Markdown
  `{{ui:key}}` anchor tokenizer, 11 controlled whitelist components (including pure-SVG 5-kind charts),
  local-vs-explicit submit isolation, selection/block `QuoteRef` with Host `quote_audience_denied`
  enforcement, `(principal, scope, grantVersion, viewGeneration)` race-guarded Memory Popover with
  pagination & `memoryFocus` handoff, and live `bindingContextUsage` + independent multi-recipient
  Room Context Ring. Verified across adversarial real-Host security/replay suites, Chromium suites,
  and full confined `pnpm build && TMPDIR=/tmp pnpm check`.
- [E08 — Personal Center 4 views, bounded memory graph & governance, model connections/Skills & Bot lifecycle UI](E08-personal-center-memory-graph-and-lifecycle-closeout.md)
  — frontend phase accepted on `2026-11-21` (**completes the initial `E05`–`E08` frontend shell phase;
  Phase-1 handover snapshot archived in [`E08-frontend-closeout-handover.md`](E08-frontend-closeout-handover.md),
  superseded by active Phase-2 full-stack & motion cards in [`../README.md`](../README.md)**); shipped read-only Host
  `usageLedger` (real DSH request counts, Fork `cutSeq` deduplication, honest unreported `—` &
  `统计不完整`), `providerDirectory` (honest 4-state readiness from real registrations + observed
  success), `botSkills` + pre-transaction `updateBotProfile` validation (public Workers unaffected),
  `lifecycleImpact` & `lifecycleOp` + 5-step Archive Pre-Handover Wizard + restore notice +
  two-step Permanent Delete confirmation with per-layer cleanup progress & Room `"已删除"`
  tombstone, static-route `returnContext` (`返回会话`), deterministic bounded 1-hop Memory Graph
  Canvas (pan/zoom/search/3 edge classes/60-node cap/list fallback) + Detail Drawer + read-only
  Source Viewer + idempotent Correction Form + `(principal, scope, grantVersion, viewGeneration)`
  race guard. Verified across real `ExodusHost` + Chromium suites and full confined `pnpm build &&
  TMPDIR=/tmp pnpm check`.
- [E08 handover snapshot — Phase-1 unwired surface audit](E08-frontend-closeout-handover.md)
  — archived on `2026-11-21`; records the exact unwired Alaya/Import/Lifecycle/DSH seams at the
  end of `E08`, now superseded by active Phase-2 cards (`E09`, `E04`, `E10`, `E11`).
- [UI Craft Waves 1–3 — static layout, track semantics, canvas preview, peer orbs & Personal Center polish](UI-craft-waves-1-to-3-baseline.md)
  — accepted on `2026-11-21` (`488daa8`, `070141f`, `90288d7`; 91 files / 510 tests); establishes
  the static Mint Mist layout, integer 6-tier typography, foreground/background track geometry,
  single-bar preview, graduated `LiquidPeerStage` orbs, full-canvas static routes, and Personal
  Center / Settings / Import visual hierarchy. Live full-stack wiring and full §7.3 dynamic
  motion choreography proceeded and closed in Phase 2 (`E09`, `E04`, `E10`, `E11`).
- [E09 — live session streaming/process projections, `exodus-workspace/*` 5-tab IDE, `skillFilterPolicy` & `exodus-models/*`](E09-live-session-streaming-workspace-and-ide-wiring.md)
  — accepted on `2026-11-21` (Wave 1 `c1e10ea`, full-stack closeout `0e6fadd`); delivers bare
  root `/` auto-entry into `LiveWorkspaceRoot` (preserving `#mode=proof`), persistent local
  `pnpm dev` (`scripts/dev-exodus.mjs`), extended `exodusTranscript` (`createdAt`,
  `streamingTurn`, `turnProcesses`, `connectorActivity`), `exodus-workspace/*` read-only
  containment (`realpath` + `O_NOFOLLOW`) for the 5-tab IDE and Composer `@file`, runtime
  `bot_main` / `room_member` / `bot_fork` `skillFilterPolicy` enforcement (ephemeral Workers
  isolated), and `exodus-models/*` + `ConfigurableLlmAdapter` + DSH `0600` `ctx.credentials`
  write-only key management with hot `model_unavailable -> ready` recalculation. Paid external
  cloud LLM endpoints remain `NOT_VERIFIED` by provider-free policy (verified via loopback SSE).
- [E04 — Memory-Optional progressive UX, Alaya subprocess bridge, cross-subject ACL/revocation & redacted import](E04-alaya-integration-acl-and-import-pipeline.md)
  — accepted on `2026-11-21` (Wave 1 `c1e10ea`, full-stack closeout `0e6fadd`); delivers the
  `not_configured -> connected -> degraded` progressive Memory-Optional runtime, `exodus-import/*`
  read-only incremental `Codex CLI` / `Claude Code` JSONL scan + local redaction + batch recovery,
  and `exodus-memory/*` + `mountHostMemoryRuntime` wired to process-isolated `Do-SOUL-Alaya`
  (`15a435d17` / daemon `0.3.11` / protocol `44.0.0`, AGPL-3.0-only boundary) with `Codec v2`
  delta decoding, scoped `exodus_memory_recall` / `exodus_memory_open_source` DSH tools (absent
  from public Workers), `(Bot readable ∩ Room deliverable)` ACL, revoked-session replay fencing,
  1-hop graph + `correct` / `retire` governance, and empty `UNWIRED_LIFECYCLE_CONSUMERS` (`[]`).
  Unseeded LLM-driven Alaya Garden background memory formation remains `NOT_VERIFIED`.
- [E10 — organic motion choreography, WAAPI FLIP identity flight & spatial craft](E10-organic-motion-choreography-and-spatial-craft.md)
  — accepted on `2026-11-21` (Wave 1 `c1e10ea`, full-stack closeout `0e6fadd`); delivers
  `identity-shared-flight.ts` WAAPI FLIP across Companion Card and floating header, fixed-width
  `Name <-> Memory` morph, right-edge Kokonut Gaussian `scroll-index-ruler`, Composer 3-state
  morph, spring queue drawer & tabular rolling counters, `TurnProcessRow` Grid height + SVG
  stroke checkmarks, sliding tab indicators, `rail-fluid-tooltip.tsx`, Room focus clustering,
  `usePresence` non-blocking exit choreography, mint-mist shimmer skeletons, and
  `prefers-reduced-motion` degradation.
- [E11 — zero-mock full-stack closeout, E2E live acceptance & UX signoff](E11-end-to-end-zero-mock-closeout-and-ux-signoff.md)
  — accepted on `2026-11-21` (`0e6fadd` on `main`); verifies all 5 live RPC namespaces on
  `LiveWorkspaceRoot`, empty `UNWIRED_LIFECYCLE_CONSUMERS`, clean root `/` cold boot -> Bot
  lifecycle cleanup without Alaya (`not_configured`), and confined live Alaya capture/ACL/graph/
  retirement/revocation end-to-end in Chromium. Paid external cloud LLM endpoints and unseeded
  LLM-driven Alaya Garden background memory formation remain `NOT_VERIFIED`.
