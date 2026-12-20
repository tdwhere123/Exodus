import type { IdAllocatorV2Error } from "@exodus/provider-core/server/IdAllocator";
import type { CommandId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { EventSinkV2Error } from "../../commit/EventSink.ts";
import type { ThreadCommandReceipt } from "../../../kernel/CommandReceiptStore.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { OrchestratorV2DispatchResult } from "./dispatchPlan.ts";
import { mapDispatchError, OrchestratorDispatchError, type OrchestratorV2Error } from "./errors.ts";

export function makeSteerClear({
  projectionStore,
  writeSystemEvents,
  returnUnreadSteer,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly writeSystemEvents: (
    events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">>,
  ) => Effect.Effect<void, IdAllocatorV2Error | EventSinkV2Error>;
  readonly returnUnreadSteer: (
    threadId: ThreadId,
    run: OrchestrationV2Run,
    message: OrchestrationV2ConversationMessage,
    interruptCommandId: CommandId,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}) {
  // Called under the thread lock. Pin the provider outcome before admitting any returned messages;
  // the per-message receipts can then replay after a partial write or restart.
  return Effect.fn("Orchestrator.reconcileSteerClear")(
    function* (
      command: Extract<
        OrchestrationV2ServerCommand,
        { readonly type: "queue.reconcile-steer-clear" }
      >,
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
      const { unreadMessageIds } = outcome;
      const sourceRun = projection.runs.find((run) => run.id === hold.runId);
      if (sourceRun === undefined) return yield* reject("The stopped run is missing.");
      if (clear.status !== "pending" && clear.status !== "returning") {
        return yield* reject("The native steer clear outcome has already been recorded.");
      }
      const allowedIds = clear.messageIds;
      if (
        new Set(unreadMessageIds).size !== unreadMessageIds.length ||
        unreadMessageIds.some((id) => !allowedIds.includes(id)) ||
        (clear.status === "returning" &&
          unreadMessageIds.some((id, index) => id !== allowedIds[index])) ||
        (clear.status === "returning" && allowedIds.length !== unreadMessageIds.length)
      ) {
        return yield* reject(
          "The steer clear result conflicts with the recorded message identities.",
        );
      }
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
        const existingRun = projection.runs.find(
          (run) =>
            run.id === message?.runId &&
            run.userMessageId === messageId &&
            run.ordinal > sourceRun.ordinal &&
            (run.status === "queued" || run.status === "cancelled"),
        );
        if (existingRun !== undefined) continue;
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

export const validateSteerClearReceipt = Effect.fn("Orchestrator.validateSteerClearReceipt")(
  function* (
    command: OrchestrationV2ServerCommand,
    receipt: ThreadCommandReceipt,
    storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  ) {
    if (command.type === "queue.reconcile-steer-clear") {
      const reconciled = storedEvents.find(
        ({ sequence, event }) =>
          sequence <= receipt.resultSequence && event.type === "thread.queue-pause-updated",
      )?.event;
      const hold =
        reconciled?.type === "thread.queue-pause-updated" ? reconciled.payload.hold : null;
      const { outcome } = command;
      const clear = hold?.steerClear;
      const matchesOutcome =
        outcome.status === "unknown"
          ? clear?.status === "unknown"
          : clear?.status === "reconciled" &&
            clear.messageIds.length === outcome.unreadMessageIds.length &&
            outcome.unreadMessageIds.every((id, index) => id === clear.messageIds[index]);
      if (hold?.interruptCommandId !== command.interruptCommandId || !matchesOutcome) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The steer clear result conflicts with the committed reconciliation.",
        });
      }
    }
  },
);
