import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2StoredEvent } from "@exodus/contracts/execution";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { EventSinkV2 } from "../../commit/EventSink.ts";
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { makeChildSettlement } from "../delegation/childSettlement.ts";
import { delegatedTaskTerminalStatus } from "../delegation/subagentFinalization.ts";
import { startDeferredSteerWake, type CommitDeferredSteer } from "./deferredSteerWake.ts";
import type { makeQueuedRunRecovery } from "./queuedRunRecovery.ts";
import type { makeQueuedRunStart } from "./queuedRunStart.ts";

type StoredRunUpdate = OrchestrationV2StoredEvent & {
  readonly event: Extract<OrchestrationV2StoredEvent["event"], { readonly type: "run.updated" }>;
};

function advancesBindingLifecycle(stored: OrchestrationV2StoredEvent): stored is StoredRunUpdate {
  if (stored.event.type !== "run.updated") return false;
  const run = stored.event.payload;
  // Recovery owns old rows. Held delegated work still needs to update its parent card.
  if (String(stored.commandId).startsWith("command:runtime-reconcile:")) {
    return run.delegatedTaskId !== undefined && run.status === "queued" && run.queueHeld === true;
  }
  return (
    delegatedTaskTerminalStatus(run.status) !== null ||
    (run.delegatedTaskId !== undefined &&
      (run.status === "queued" || run.status === "starting" || run.status === "waiting"))
  );
}

export const startBindingQueueLifecycle = Effect.fn("BindingQueue.startLifecycle")(function* ({
  projectionStore,
  eventSink,
  threadDispatch,
  queue,
  retryContinuationStart,
  childSettlement,
  commitSteer,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly eventSink: Pick<EventSinkV2["Service"], "latestSequence" | "stream">;
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly queue: Pick<ReturnType<typeof makeQueuedRunStart>["queue"], "advanceAfterTerminal">;
  readonly retryContinuationStart: ReturnType<
    typeof makeQueuedRunRecovery
  >["retryContinuationStart"];
  readonly childSettlement: Effect.Success<ReturnType<typeof makeChildSettlement>>;
  readonly commitSteer: CommitDeferredSteer;
}) {
  const handleRunUpdate = Effect.fn("BindingQueue.handleRunUpdate")(
    function* ({ event: { threadId, payload: run } }: StoredRunUpdate) {
      if (delegatedTaskTerminalStatus(run.status) !== null) {
        // A pending restart continuation must be visible before the parent hears of the failure.
        if (run.status === "failed" && run.restartContinuationOfRunId !== undefined) {
          yield* threadDispatch.withLock(threadId, retryContinuationStart(threadId, run.id)).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to schedule a restart continuation retry", {
                threadId,
                runId: run.id,
                cause,
              }),
            ),
          );
        }
        yield* threadDispatch.withLock(
          threadId,
          childSettlement.settleDelegatedCompletion(threadId, run.id),
        );
        yield* threadDispatch
          .withLock(threadId, queue.advanceAfterTerminal(threadId, run))
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to start the next queued run", { threadId, cause }),
            ),
          );
      }
      // A parent lock must never be nested inside the child lock.
      yield* childSettlement.updateDelegatedParentTask(threadId, run.id);
    },
    (effect, stored) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to advance the binding lifecycle", {
            threadId: stored.event.threadId,
            sequence: stored.sequence,
            cause,
          }),
        ),
      ),
  );

  // Establish all live tails at one durable cursor, without replaying prior processes' terminals.
  // Each binding shares one runner; no lock acquisition on a busy binding stalls a different one.
  const threadReactions = yield* KeyedLock.makeRunner<ThreadId>();
  const afterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  yield* eventSink.stream({ afterSequence, eventType: "run.updated" }).pipe(
    Stream.filter(advancesBindingLifecycle),
    Stream.runForEach((stored) =>
      threadReactions.run(stored.event.threadId, handleRunUpdate(stored)),
    ),
    Effect.forkScoped,
  );
  yield* startDeferredSteerWake({
    projectionStore,
    eventSink,
    threadDispatch,
    threadReactions,
    afterSequence,
    commitSteer,
  });
  yield* childSettlement.startChildWorkSettlement({ eventSink, threadReactions, afterSequence });
});
