import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2StoredEvent,
  RunId,
} from "@exodus/contracts";
import * as Effect from "effect/Effect";

import type { CommandReceiptV2 } from "../journal/CommandReceiptStore.ts";
import type { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import { mapDispatchError, OrchestratorDispatchError } from "./errors.ts";
import type { makeQueuedRunStart } from "./execution/queuedRunStart.ts";

export function makeAcceptedQueueStart({
  projectionStore,
  startNextQueuedRun,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">;
  readonly startNextQueuedRun: ReturnType<typeof makeQueuedRunStart>["startNextQueuedRun"];
}) {
  return Effect.fn("orchestrationV2.dispatch.startAcceptedQueue")(function* (
    command: OrchestrationV2ServerCommand,
    receipt: CommandReceiptV2,
    storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
    replayingReceipt = false,
  ) {
    const accepted = storedEvents
      .filter(
        ({ sequence, event }) =>
          sequence <= receipt.resultSequence && event.threadId === receipt.threadId,
      )
      .map(({ event }) => event);
    const releasedPause = accepted.find(
      (event) => event.type === "thread.queue-pause-updated" && event.payload.hold === null,
    );
    if (releasedPause?.type === "thread.queue-pause-updated") {
      const thread = yield* projectionStore
        .getThread(receipt.threadId)
        .pipe(mapDispatchError(command));
      if (thread.queuePause?.version !== releasedPause.payload.version) return;
    }
    if (command.type === "queued-run.start") {
      const target = storedEvents.find(
        ({ event, sequence }) =>
          sequence <= receipt.resultSequence &&
          event.type === "run.updated" &&
          event.threadId === receipt.threadId &&
          event.queuedRunStartTarget === true &&
          event.payload.status === "queued" &&
          event.payload.queueHeld === false,
      );
      if (target?.event.runId !== command.runId) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause:
            "The receipt does not identify the requested run as the accepted queue start target.",
        });
      }
      yield* mapDispatchError(command)(
        startNextQueuedRun(receipt.threadId, {
          userStarted: true,
          queuedRunId: target.event.runId,
          replayingReceipt,
        }),
      );
    } else if (
      command.type === "queue.resume" ||
      (command.type === "message.dispatch" && command.heldQueueDisposition !== undefined)
    ) {
      if (command.type === "message.dispatch" && releasedPause === undefined) return;
      const allowedRunIds = new Set<RunId>(
        releasedPause?.type === "thread.queue-pause-updated"
          ? releasedPause.resumedRunIds
          : undefined,
      );
      for (const event of accepted) {
        if (
          (event.type === "run.updated" || event.type === "run.created") &&
          event.payload.status === "queued" &&
          event.payload.queueHeld !== true
        )
          allowedRunIds.add(event.payload.id);
      }
      if (allowedRunIds.size === 0) return;
      yield* mapDispatchError(command)(
        startNextQueuedRun(receipt.threadId, {
          userStarted: true,
          allowedRunIds,
          replayingReceipt,
        }),
      );
    }
  });
}
