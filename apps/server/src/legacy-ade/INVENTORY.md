# Legacy ADE Inventory (`apps/server/src/legacy-ade`)

Server-side legacy ADE compatibility modules isolated in this directory and assembled exclusively through [`apps/server/src/composition/legacy/`](../composition/legacy/legacyLayers.ts). Core Exodus runtime (`apps/server/src/composition/runtime/runtimeLayer.ts`) and core transport layers (`apps/server/src/transport/**`) do not import from this directory.

## Retired in `B17`

- **`pull-request-watch/` (8 modules deleted):** Retired native coding-thread PR babysitting (`PullRequestWatchPort`, `PullRequestWatchReactor`, `PullRequestWatchService`, `PullRequestWakeAuthorization`, `watch_pull_request`, `unwatch_pull_request`, `thread.pull-request.watch`, `thread.pull-request-watch.sync`). Ordinary PR linking, `PullRequestSyncReactor`, `PullRequestSharedObservation`, and Workflow PR waits remain intact in core domains.
- **`scheduled-tasks/` (15 modules deleted; 2 core ingress modules extracted):** Retired native coding-thread scheduled tasks (`ScheduledTaskService`, `scheduledTaskStore`, `scheduledTaskRunner`, `scheduledTaskOccurrence`, `scheduledTaskExecutionGuards`, `scheduledTasks`, `schedule_task`, `list_scheduled_tasks`, `delete_scheduled_task`, `run_scheduled_task_now`, `bindToCurrentThread`, scheduled-task `freshSession`, `scheduledTaskObservation`, and `McpAccess` scheduled-task fences). Extracted live core webhook ingress to [`apps/server/src/transport/http/routes/webhookRoute.ts`](../transport/http/routes/webhookRoute.ts) and [`apps/server/src/automation/delivery/RelayDeliveryProof.ts`](../automation/delivery/RelayDeliveryProof.ts).

## Remaining Module Inventory (1 module)

### `threads/` (1 module)

- [`ScratchThreadPromotion.ts`](./threads/ScratchThreadPromotion.ts) — Promotes legacy "No project" scratch folders into a real project (`projects.createFromThread`). Retained solely for Phase-2 `apps/mobile` (`apps/mobile/src/features/threads/turnThreadIntoProject.ts`).

## Remaining Active Consumers

- **`composition/legacy/`** (server composition isolation boundary):
  - [`legacyLayers.ts`](../composition/legacy/legacyLayers.ts) — Wires `ScratchThreadPromotion` alongside core `ResourceCleanupService.layer`.
  - [`legacyTransportHandlers.ts`](../composition/legacy/legacyTransportHandlers.ts) — Provides `LegacyScratchThreadPromotionExtension` (`projects.createFromThread`) and retired-stub `LegacyCollaborationRpcExtension` (empty stream + explicit `ScheduledTaskError` retirement responses for Phase-2 `apps/mobile` compatibility).
- **`apps/mobile`** (Phase-2 mobile UI, out of Phase-1 scope):
  - `apps/mobile/src/features/threads/turnThreadIntoProject.ts` (`projects.createFromThread`)
  - Legacy `WS_METHODS.scheduledTasks*` client declarations in `packages/client-runtime/src/host/settings/server/server.ts` and `@exodus/contracts/legacy-ade`

## Final Removal Gate (Phase 2 — Mobile Migration)

Once `apps/mobile` no longer calls `projects.createFromThread` or imports `WS_METHODS.scheduledTasks*` / `@exodus/contracts/legacy-ade`, delete:

- `apps/server/src/composition/legacy/**`
- `apps/server/src/legacy-ade/**`
- `LegacyCollaborationRpcExtension` and `LegacyScratchThreadPromotionExtension`
- `@exodus/contracts/legacy-ade`
