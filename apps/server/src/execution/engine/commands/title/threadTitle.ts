import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import type { PendingExecutionEffect } from "../../../outbox/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { makeCommandEvent } from "../router/context.ts";
import type {
  CommandDispatchPlan,
  OrchestratorV2DispatchResult,
} from "../../../kernel/commandPlan.ts";
import {
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../../../kernel/commandErrors.ts";

export type CompleteThreadTitleCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.title.regeneration.complete" }
>;

export class ThreadTitleWrites extends Context.Service<
  ThreadTitleWrites,
  (
    command: CompleteThreadTitleCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>
>()("@exodus/server/execution/engine/commands/title/threadTitle/ThreadTitleWrites") {}

// Deliver even without a live session: a turn may still be publishing it.
export const providerThreadTitleEffect = (
  command: Pick<CompleteThreadTitleCommand, "commandId" | "threadId">,
  title: string,
): PendingExecutionEffect => ({
  id: `effect:${command.commandId}:provider-session.apply-thread-title`,
  commandId: command.commandId,
  threadId: command.threadId,
  request: { type: "provider-session.apply-thread-title", title },
});

function completeTitle(
  thread: OrchestrationV2AppThread,
  command: CompleteThreadTitleCommand,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  // A rename or newer generation can supersede the job while its model call is in flight.
  if (thread.titleRegeneration?.requestId !== command.requestId) return thread;
  return {
    ...thread,
    ...(command.title === undefined ? {} : { title: command.title, titleRenamed: false }),
    ...(command.outcome === undefined
      ? {}
      : {
          lastTitleRegeneration: {
            ...command.outcome,
            requestId: command.requestId,
            completedAt: now,
          },
        }),
    titleRegeneration: null,
    updatedAt: now,
  };
}

export function makeThreadTitleWrites({
  projectionStore,
  idAllocator,
  threadDispatch,
  commit,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">;
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly commit: (
    command: CompleteThreadTitleCommand,
    plan: Effect.Effect<CommandDispatchPlan, OrchestratorV2Error>,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}) {
  const plan = Effect.fn("ThreadTitleWrites.plan")(function* (command: CompleteThreadTitleCommand) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapProjectionError(command.threadId));
    if (thread.deletedAt !== null) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} is deleted.`,
      });
    }
    const now = yield* DateTime.now;
    const updated = completeTitle(thread, command, now);
    // A superseded completion keeps its existing metadata event and sequence, but no rename.
    const event = yield* makeCommandEvent<
      Extract<OrchestrationV2DomainEvent, { readonly payload: OrchestrationV2AppThread }>
    >(idAllocator, command, {
      type: "thread.metadata-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: updated,
    });
    return {
      events: [event],
      effects:
        updated.title === thread.title ? [] : [providerThreadTitleEffect(command, updated.title)],
    } satisfies CommandDispatchPlan;
  });

  return ThreadTitleWrites.of((command) =>
    threadDispatch.withLock(command.threadId, commit(command, plan(command))),
  );
}
