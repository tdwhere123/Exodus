# client-runtime `legacy-ade` inventory

Temporary ADE leftovers exported only through the five `./legacy-ade/*` subpaths
in `packages/client-runtime/package.json`. Target domains (`host`, `access`,
`source`, `bot`, `conversation`, `execution`, `work`, `observation`,
`automation`, `workflow`, `workspace`, `content`, `protocol`) do not import
this tree. The only `legacy-ade` imports under `packages/client-runtime/src/`
are `@exodus/contracts/legacy-ade` inside these modules.

## Subpaths

| Subpath                        | Owns                                                                                                                                                                   | Live consumers                                                                                      | Removal gate                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------- |
| `./legacy-ade/pr-watch`        | Thread pull-request link compatibility (`threadPullRequestLinkMode`, `planThreadPullRequestMutation`, visible linked-thread helpers; native PR watch retired in `B17`) | `apps/mobile` pull-request and issue surfaces (`apps/web` consumers removed in `F1i`)               | Phase-2 `apps/mobile` migration. |
| `./legacy-ade/scheduled-tasks` | Scheduled-task timezone, webhook address, worktree base-ref helpers (server engine retired in `B17`)                                                                   | `apps/mobile` settings scheduled-task routes (`apps/web` consumers removed in `F1i`)                | Phase-2 `apps/mobile` migration. |
| `./legacy-ade/thread-controls` | Native thread commands, lifecycle, title, undo, visits, activity announcement, orchestration atoms (`watchThreadPullRequest` retired in `B17`)                         | `apps/mobile` composer, thread detail, home actions, outbox (`apps/web` consumers removed in `F1i`) | Phase-2 `apps/mobile` migration. |
| `./legacy-ade/thread-shell`    | Archived threads, families, older-settled shelf, inbox/settled sort, search, tag filter, shell presentation                                                            | `apps/mobile` home/archive/thread list (`apps/web` consumers removed in `F1i`)                      | Phase-2 `apps/mobile` migration. |
| `./legacy-ade/thread-ui`       | Side-thread presentation, composer thread items, prompt links, thread-reference copy targets                                                                           | `apps/mobile` composer, hardware keyboard, prompt links (`apps/web` consumers removed in `F1i`)     | Phase-2 `apps/mobile` migration. |

`apps/desktop` has no `./legacy-ade/*` imports.

## Isolation

- Target-domain modules under `packages/client-runtime/src/` import none of
  `@exodus/client-runtime/legacy-ade/*` and none of relative `legacy-ade/`
  paths.
- `execution/engine/projection/threads.ts` does not re-export thread-shell or
  thread-controls symbols. Consumers import those from the subpaths above.
- Project create/update/delete dispatch lives in `workspace/project/` and is
  exported from `@exodus/client-runtime/workspace`.

## Pre-`B17` Blockers Outside `legacy-ade/`

- **`host/settings/server/server.ts` (`packages/client-runtime/src/host/settings/server/server.ts`, lines 1118–1336):**
  Hosts the eight `scheduledTask*` RPC atoms wired through `WS_METHODS.scheduledTasks*`
  (`@exodus/contracts/protocol/rpc`) rather than `@exodus/contracts/legacy-ade`
  directly, so `B17` must audit and remove/replace this block alongside
  `legacy-ade/`:
  - `scheduledTaskWebhookDeliveries` (line 1118)
  - `scheduledTaskWebhookDelivery` (line 1122)
  - `scheduledTasksLive` (line 1146)
  - `upsertScheduledTask` (line 1306)
  - `setScheduledTaskEnabled` (line 1312)
  - `deleteScheduledTask` (line 1318)
  - `runScheduledTaskNow` (line 1327)
  - `rotateScheduledTaskWebhookToken` (line 1331)
    Live consumers: pre-`F1i` `apps/web` (`ScheduledTasksSettings.tsx`,
    `ThreadAutomationsPanel.tsx`, `TimelineUserMessageRow.tsx`) and `apps/mobile`
    (`SettingsScheduledTasksRouteScreen.tsx`, `ThreadFeed.tsx`,
    `ThreadQueueControl.tsx`).
- **`apps/mobile` live `@exodus/client-runtime/legacy-ade/*` & `@exodus/contracts/legacy-ade` imports:**
  `F1i` retires `apps/web` only; `apps/mobile` remains an active consumer of
  all five `./legacy-ade/*` subpaths (`pr-watch`, `scheduled-tasks`,
  `thread-controls`, `thread-shell`, `thread-ui`) across `features/settings/`,
  `features/pull-requests/`, `features/issues/`, `features/archive/`,
  `features/home/`, `features/keyboard/`, `features/prompt-links/`,
  `features/threads/`, `lib/{copyThreadReference.ts,projectThreadStartTurn.ts}`,
  and `state/` (`environments.ts`, `orchestration.ts`,
  `pending-thread-creation.ts`, `olderSettledShelf.ts`, `queries.ts`,
  `thread-outbox-model.ts`, `threadOutboxDelivery.ts`, `threads.ts`,
  `use-thread-composer-state.ts`). `B17` cannot drop these subpaths, the
  `server.ts` `scheduledTask*` atoms, or `@exodus/contracts/legacy-ade` until
  both `apps/web` (`F1i`) and `apps/mobile` are migrated.
