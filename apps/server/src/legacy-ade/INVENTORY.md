# Legacy ADE Inventory (`apps/server/src/legacy-ade`)

All server-side legacy ADE runtime modules are isolated in this directory and assembled exclusively through [`apps/server/src/composition/legacy/`](../composition/legacy/legacyLayers.ts). Core Exodus runtime (`apps/server/src/composition/runtime/runtimeLayer.ts`) and core transport layers (`apps/server/src/transport/**`) do not import from this directory.

## Module Inventory (24 modules)

### `pull-request-watch/` (8 modules)
- [`PullRequestWakeAuthorization.ts`](./pull-request-watch/PullRequestWakeAuthorization.ts) — Legacy PR wake authorization and binding lookup (`readPullRequestWatchBinding`) for thread-level PR watch wake decisions.
- [`PullRequestWatchPlanner.ts`](./pull-request-watch/PullRequestWatchPlanner.ts) — Legacy wake planner evaluating watch state transitions into agent wake decisions.
- [`PullRequestWatchReactor.ts`](./pull-request-watch/PullRequestWatchReactor.ts) — Background reactor polling/streaming watched PR changes and waking owning threads.
- [`PullRequestWatchRemarks.ts`](./pull-request-watch/PullRequestWatchRemarks.ts) — Remark selection/formatting helper for legacy PR watch wake prompts.
- [`PullRequestWatchService.ts`](./pull-request-watch/PullRequestWatchService.ts) — Stateful service managing `watch_pull_request` / `unwatch_pull_request` state per thread.
- [`pullRequestWatch.ts`](./pull-request-watch/pullRequestWatch.ts) — Legacy PR watch formatting helpers and re-exports over workspace evaluation logic.
- [`pullRequestWatchDelivery.ts`](./pull-request-watch/pullRequestWatchDelivery.ts) — Transaction helper writing legacy PR watch facts into the orchestration event store.
- [`pullRequestWatchFacts.ts`](./pull-request-watch/pullRequestWatchFacts.ts) provides the fact batch passed to the transactional PR watch writer.

### `scheduled-tasks/schedule/` (6 modules)

Next-run computation uses the shared [schedule clock primitives](../host/perception/scheduleClockPrimitives.ts).

- [`ScheduledTaskService.ts`](./scheduled-tasks/schedule/ScheduledTaskService.ts) — Thin service facade exposing CRUD, subscriptions, manual `runNow`, webhook token rotation, and delivery queries.
- [`scheduledTaskExecutionGuards.ts`](./scheduled-tasks/schedule/scheduledTaskExecutionGuards.ts) — Target-thread protection checks (`requireUnprotectedDestinationThread`), enable/move helpers, and schedule normalization.
- [`scheduledTaskOccurrence.ts`](./scheduled-tasks/schedule/scheduledTaskOccurrence.ts) — Lease claims (`markRunning`), stuck-run recovery, thread binding, outcome persistence, and missed-run rescheduling.
- [`scheduledTaskRunner.ts`](./scheduled-tasks/schedule/scheduledTaskRunner.ts) — Scheduled and observation-backed task execution (`runObservedTask`, `runTask`, `runNow`, `runDueTasks`).
- [`scheduledTaskStore.ts`](./scheduled-tasks/schedule/scheduledTaskStore.ts) — SQLite store queries, row codecs, webhook endpoint projection, and `ScheduledTaskWebhookOrigin` ref.
- [`scheduledTasks.ts`](./scheduled-tasks/schedule/scheduledTasks.ts) — MCP handler builders (`scheduleTask`, `listScheduledTasks`, `updateScheduledTask`, `deleteScheduledTask`) using injected structural dependencies.

### `scheduled-tasks/webhook/` (9 modules)
- [`RelayDeliveryProof.ts`](./scheduled-tasks/webhook/RelayDeliveryProof.ts) — Relay webhook mint-JWT delivery verification service.
- [`webhookDedupe.ts`](./scheduled-tasks/webhook/webhookDedupe.ts) — SQLite replay/coalesce dedupe, relay claim/release helpers, and in-memory token-bucket rate state (`makeWebhookRateState`).
- [`webhookDeliveryLog.ts`](./scheduled-tasks/webhook/webhookDeliveryLog.ts) — Bounded delivery history persistence, lookup, and webhook bearer token hashing/rotation.
- [`webhookFilter.ts`](./scheduled-tasks/webhook/webhookFilter.ts) — Field-path filter matcher over parsed webhook payloads/headers.
- [`webhookIngress.ts`](./scheduled-tasks/webhook/webhookIngress.ts) — HTTP webhook authentication, body/rate/filter guards, and observation vs. unobserved dispatch handoff.
- [`webhookQueueDispatcher.ts`](./scheduled-tasks/webhook/webhookQueueDispatcher.ts) — Immediate and coalesced pending webhook delivery dispatcher (`dispatchPending`, `runWebhookDelivery`).
- [`webhookRoute.ts`](./scheduled-tasks/webhook/webhookRoute.ts) — HTTP API group (`EnvironmentHttpApi`, `"webhooks"`) handling inbound webhook requests.
- [`webhookTemplate.ts`](./scheduled-tasks/webhook/webhookTemplate.ts) — Untrusted webhook prompt template rendering.
- [`webhookVerification.ts`](./scheduled-tasks/webhook/webhookVerification.ts) — HMAC webhook signature verification.

### `threads/` (1 module)
- [`ScratchThreadPromotion.ts`](./threads/ScratchThreadPromotion.ts) — Promotes legacy "No project" scratch folders and bound scheduled tasks into a real project (`projects.createFromThread`).

## Active Consumers
- **`composition/legacy/`** (server composition isolation boundary):
  - [`legacyLayers.ts`](../composition/legacy/legacyLayers.ts) wires PR watch facts and its reactor, scheduled tasks, scratch thread promotion, and resource cleanup into startup.
  - [`legacyRoutes.ts`](../composition/legacy/legacyRoutes.ts) — Registers `WebhookRoute.layer` with `RelayDeliveryProof.layer`.
  - [`legacyTransportHandlers.ts`](../composition/legacy/legacyTransportHandlers.ts) — Populates `transport/ws/` (`LegacyCollaborationRpcExtension`, `LegacyScratchThreadPromotionExtension`) and `transport/mcp/` (`LegacyOrchestratorScheduledTaskMcpExtension`, `LegacyThreadScheduledTaskMcpExtension`, `LegacyPullRequestWatchMcpExtension`) optional `Context.Reference` extension ports.
- **`execution/engine/`** (legacy ADE thread/reaction runtime adapters):
  - `Orchestrator.ts`, `commandRouter.ts`, `threadStop.ts`, `pullRequestLinks.ts` (`PullRequestWatchPort`)
  - `ResourceCleanupService.ts` (`ScheduledTaskService` optional cleanup extension)
- **`workflow/` & `automation/` (live webhook ingress & contract bridge — pre-`B17` split prerequisite):**
  - [`webhookRoute.ts`](./scheduled-tasks/webhook/webhookRoute.ts) and [`RelayDeliveryProof.ts`](./scheduled-tasks/webhook/RelayDeliveryProof.ts) implement `EnvironmentHttpApi` group `"webhooks"` (`/api/hooks/:hookId/:token`, `/webhooks/:hookId` ingress), which currently routes **both** live `Workflows.deliver` (`hookId` starting with `Workflows.HOOK_PREFIX`) and `ScheduledTaskService.triggerWebhook` -> [`webhookIngress.ts`](./scheduled-tasks/webhook/webhookIngress.ts) (where non-task `hookId`s dispatch first-class Observation webhooks via `ingestFirstClassWebhook` in [`apps/server/src/automation/delivery/webhookObservation.ts`](../automation/delivery/webhookObservation.ts)).
  - [`apps/server/src/automation/delivery/webhookObservation.ts`](../automation/delivery/webhookObservation.ts) imports `ScheduledTaskWebhookDeliveryId` (and `type ScheduledTask`) from `@exodus/contracts/legacy-ade` (ratcheted in `no-target-imports-legacy`).
- **Pre-`F1i` `apps/web` & `packages/client-runtime`**:
  - `apps/web/src/components/settings/ScheduledTasksSettings.tsx`, `scheduledTasksSettings.logic.ts`
  - `apps/web/src/components/chat/ThreadAutomationsPanel.tsx`, `threadFindStore.ts`, `threadTitleRegenerationToast.ts`
  - `packages/client-runtime/src/legacy-ade/scheduled-tasks/{scheduledTaskWebhook.ts,webhookAddress.ts}`, `packages/client-runtime/src/legacy-ade/thread-shell/threadSearch.ts`, `packages/client-runtime/src/legacy-ade/thread-controls/threadTitleRegeneration.ts`
  - Wire contracts in `@exodus/contracts/legacy-ade`
- **`apps/mobile`** (live consumer alongside pre-`F1i` `apps/web`):
  - `apps/mobile/src/features/settings/SettingsScheduledTasksRouteScreen.tsx`, `ScheduledTaskPickerScreens.tsx`, `scheduledTaskDraft.ts`, `apps/mobile/src/features/threads/{ThreadFeed.tsx,ThreadQueueControl.tsx}`, `apps/mobile/src/state/queries.ts`
  - Active imports across all five `@exodus/client-runtime/legacy-ade/*` subpaths and `@exodus/contracts/legacy-ade`

## Native Exodus Isolation (Zero Binding Overlap)
- Legacy scheduled tasks, PR watches, and scratch-thread promotion never own or mutate native Exodus conversation bindings (`bot_main`, `room_member`, `bot_fork`, `ephemeral_worker`).
- `scheduledTaskExecutionGuards.ts` (`requireUnprotectedDestinationThread`), `McpAccess.ts` (`authorizeScheduledTask`, `fenceScheduledTaskTools`), and `PullRequestWakeAuthorization.ts` enforce isolation against native `Bot` bindings: legacy scheduled tasks target legacy standalone/unprotected threads or observation-mediated automations and refuse protected `Bot` conversation bindings.

## Exit Gates (`F1i` and `B17`)
1. **`F1i` gate (`apps/web` client migration):** Replace remaining pre-`F1i` web components (`ScheduledTasksSettings`, `ThreadAutomationsPanel`, legacy thread-search/promotion RPCs) and web `@exodus/contracts/legacy-ade` client hooks with native Exodus observation/automation and workspace workflows. (`F1i` covers `apps/web` only; `apps/mobile` remains a live consumer until mobile scheduled-task/legacy-ADE migration finishes.)
2. **Pre-`B17` webhook & contract split prerequisite:** Before deleting `legacy-ade/**` or `@exodus/contracts/legacy-ade`:
   - Extract live `/webhooks/:hookId` (`/api/hooks/:hookId/:token`) HTTP ingress and relay proof (`legacy-ade/scheduled-tasks/webhook/{webhookRoute.ts,RelayDeliveryProof.ts}`) out of `legacy-ade/` into core `transport/http/` + `automation/delivery/` so live Workflow webhooks and first-class Observation webhooks (`ingestFirstClassWebhook`) remain intact after legacy scheduled-task removal.
   - Move `ScheduledTaskWebhookDeliveryId` (or replace it with a canonical `protocol/identity` / `automation` delivery ID) and drop `ScheduledTask` type imports from [`apps/server/src/automation/delivery/webhookObservation.ts`](../automation/delivery/webhookObservation.ts).
3. **`B17` gate (server deletion):** Once **both** `F1i` (`apps/web`) and `apps/mobile` clients no longer call `webhooks` (legacy scheduled-task routes), `scheduledTasks.*`, `projects.createFromThread`, or legacy MCP tools (`schedule_task`, `list_scheduled_tasks`, `delete_scheduled_task`, `run_scheduled_task_now`, `watch_pull_request`, `unwatch_pull_request`), and the pre-`B17` webhook/contract split above is complete, remove:
   - `apps/server/src/composition/legacy/**`
   - `apps/server/src/legacy-ade/**`
   - Optional legacy extension ports in `apps/server/src/transport/{ws,mcp}/` (`LegacyCollaborationRpcExtension`, `LegacyScratchThreadPromotionExtension`, `transport/mcp/access/legacyExtensions.ts`)
   - Legacy `execution/engine/` hooks (`PullRequestWatchPort`, `ResourceCleanupService` scheduled-task branch)
   - `@exodus/contracts/legacy-ade` package contracts
