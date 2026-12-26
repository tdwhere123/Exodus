import type { IdAllocatorV2Error } from "@exodus/provider-core/server/IdAllocator";
import type { CommandId, MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionConversationMessage,
  ExecutionDomainEvent,
  ExecutionRun,
  ExecutionQueuePause,
  ExecutionServerCommand,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { EventSinkV2Error } from "../../commit/EventSink.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type {
  OrchestratorV2DispatchResult,
  QueueRecoveryWrites,
} from "../../kernel/writeAuthority.ts";
import type { ThreadCommandExecutor } from "../../kernel/ThreadCommandExecutor.ts";
import { steerClearOutcome } from "../../kernel/queue/queuePolicy.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../../kernel/commandErrors.ts";

// No native operation survives process loss. A pinned return list survives even
// after its final item moved to a new run and the old run has no pending rows.
export const recoverSteers = Effect.fn("Orchestrator.recoverSteers")(function* <E>(
  store: ProjectionStoreV2["Service"],
  locks: ThreadCommandExecutor["Service"],
  writes: QueueRecoveryWrites["Service"],
  reconcileTerminal: (threadId: ThreadId) => Effect.Effect<void, E>,
) {
  const ids = yield* store
    .getRecoveryThreadIds("unread-steers")
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to inspect steers", { cause }).pipe(Effect.as([])),
      ),
    );
  for (const threadId of ids) {
    yield* Effect.gen(function* () {
      const hold = (yield* store.getThread(threadId)).queuePause?.hold;
      if (!hold) return yield* locks.withLock(threadId, reconcileTerminal(threadId));
      const outcome = steerClearOutcome(hold.steerClear);
      if (!outcome) return;
      yield* writes.reconcileSteerClear({
        threadId,
        interruptCommandId: hold.interruptCommandId,
        outcome,
      });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to recover steers", { threadId, cause }),
      ),
    );
  }
});

function matchesClear(
  clear: NonNullable<ExecutionQueuePause["hold"]>["steerClear"],
  ids: readonly MessageId[],
) {
  if (clear.status === "returning") {
    return (
      clear.messageIds.length === ids.length &&
      ids.every((id, index) => id === clear.messageIds[index])
    );
  }
  const allowed = new Set(clear.messageIds);
  return clear.status === "pending" && ids.every((id) => allowed.delete(id));
}

function wasReturned(
  messageId: MessageId,
  source: ExecutionRun,
  message: ExecutionConversationMessage | undefined,
  runs: readonly ExecutionRun[],
) {
  return runs.some(
    (run) =>
      run.id === message?.runId &&
      run.userMessageId === messageId &&
      run.ordinal > source.ordinal &&
      (run.status === "queued" || run.status === "cancelled"),
  );
}

export function makeSteerClear({
  projectionStore,
  writeSystemEvents,
  returnUnreadSteer,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly writeSystemEvents: (
    events: ReadonlyArray<Omit<ExecutionDomainEvent, "id">>,
  ) => Effect.Effect<void, IdAllocatorV2Error | EventSinkV2Error>;
  readonly returnUnreadSteer: (
    threadId: ThreadId,
    run: ExecutionRun,
    message: ExecutionConversationMessage,
    interruptCommandId: CommandId,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}) {
  // Called under the thread lock. Pin the provider outcome before admitting any returned messages;
  // the per-message receipts can then replay after a partial write or restart.
  return Effect.fn("Orchestrator.reconcileSteerClear")(
    function* (
      command: Extract<ExecutionServerCommand, { readonly type: "queue.reconcile-steer-clear" }>,
    ) {
      const { threadId, interruptCommandId, outcome } = command;
      const projection = yield* projectionStore.getThreadRecords(threadId, ["runs", "messages"], {
        messageIds: outcome.status === "cleared" ? outcome.unreadMessageIds : [],
      });
      const pause = projection.thread.queuePause;
      const hold = pause?.hold;
      const reject = (cause: string) =>
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause,
        });
      if (pause === undefined || hold?.interruptCommandId !== interruptCommandId) {
        return yield* reject("The steer clear result does not match the active interrupt.");
      }
      const clear = hold.steerClear;
      if (outcome.status === "unknown") {
        if (clear.status !== "pending") {
          return yield* reject("The native steer clear outcome has already been recorded.");
        }
        return {
          ...pause,
          hold: {
            ...hold,
            steerClear: { status: "unknown" as const, messageIds: clear.messageIds },
          },
        };
      }
      const sourceRun = projection.runs.find((run) => run.id === hold.runId);
      if (sourceRun === undefined) return yield* reject("The stopped run is missing.");
      if (!matchesClear(clear, outcome.unreadMessageIds)) {
        return yield* reject(
          "The steer clear result conflicts with the recorded message identities.",
        );
      }
      const { turnItems } = yield* projectionStore.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
        turnItemRunIds: [sourceRun.id],
        turnItemStatuses: ["completed"],
      });
      const consumed = new Set(
        turnItems.flatMap((item) => (item.type === "user_message" ? [item.messageId] : [])),
      );
      const unreadMessageIds = outcome.unreadMessageIds.filter((id) => !consumed.has(id));
      if (clear.status === "pending") {
        yield* writeSystemEvents([
          {
            type: "thread.queue-pause-updated",
            threadId,
            occurredAt: yield* DateTime.now,
            payload: {
              ...pause,
              hold: { ...hold, steerClear: { status: "returning", messageIds: unreadMessageIds } },
            },
          },
        ]);
      }
      for (const messageId of unreadMessageIds) {
        const message = projection.messages.find((candidate) => candidate.id === messageId);
        if (wasReturned(messageId, sourceRun, message, projection.runs)) continue;
        if (message === undefined || message.runId !== sourceRun.id) {
          return yield* reject(`Steer ${messageId} is missing from the stopped run.`);
        }
        const receipt = yield* returnUnreadSteer(threadId, sourceRun, message, interruptCommandId);
        if (
          !receipt.storedEvents.some(
            ({ event }) =>
              event.type === "run.created" &&
              event.payload.status === "queued" &&
              event.payload.userMessageId === messageId,
          )
        ) {
          return yield* reject(`Steer ${messageId} was not accepted into the queue.`);
        }
      }
      return {
        version: pause.version,
        hold: {
          ...hold,
          steerClear: { status: "reconciled" as const, messageIds: unreadMessageIds },
        },
      };
    },
    (effect, command) => effect.pipe(mapDispatchError(command)),
  );
}
