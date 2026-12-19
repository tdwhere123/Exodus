import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { KeyedRunner } from "@exodus/shared/KeyedLock";
import { backgroundWorkHoldsCompletion } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import type { EventSinkV2 } from "../../commit/EventSink.ts";
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { makeCompletionCohort } from "./completionCohort.ts";
import {
  appOwnedSubagentParentThreadId,
  type makeDelegatedDeliveryOffers,
} from "./delegationRequests.ts";
import type { makeSubagentFinalization } from "./subagentFinalization.ts";

// Startup recovery settles whatever is still missed after this window.
const parentTaskSyncRetry = Schedule.exponential("1 second").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(30))),
  ),
  Schedule.upTo({ duration: Duration.hours(1) }),
);

function makeChildWorkSettlePredicate() {
  const holdingTaskIdsByProviderThread = new Map<string, ReadonlySet<string>>();
  return (stored: OrchestrationV2StoredEvent) => {
    const { event } = stored;
    if (event.type === "thread.queue-pause-updated") return true;
    if (event.type === "subagent.updated")
      return !isOrchestrationV2WorkActive(event.payload.status);
    if (event.type !== "provider-thread.updated") return false;
    const holding = new Set(
      (event.payload.pendingBackgroundTasks ?? [])
        .filter((task) => backgroundWorkHoldsCompletion([task]))
        .map((task) => task.taskId),
    );
    const previous = holdingTaskIdsByProviderThread.get(event.payload.id);
    if (holding.size > 0) holdingTaskIdsByProviderThread.set(event.payload.id, holding);
    else holdingTaskIdsByProviderThread.delete(event.payload.id);
    return previous !== undefined && [...previous].some((taskId) => !holding.has(taskId));
  };
}

// The terminal journal owner calls these at the same points on its keyed thread lane.
export const makeChildSettlement = Effect.fn("DelegatedChild.makeSettlement")(function* ({
  projectionStore,
  threadDispatch,
  finalizeAppOwnedSubagent,
  offerChildTaskDeliveries,
  finalizeDelegatedCompletionDelivery,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">;
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly finalizeAppOwnedSubagent: ReturnType<
    typeof makeSubagentFinalization
  >["finalizeAppOwnedSubagent"];
  readonly offerChildTaskDeliveries: ReturnType<
    typeof makeDelegatedDeliveryOffers
  >["offerChildTaskDeliveries"];
  readonly finalizeDelegatedCompletionDelivery: ReturnType<
    typeof makeCompletionCohort
  >["finalizeDelegatedCompletionDelivery"];
}) {
  const parentTaskSyncRetries = yield* FiberSet.make();
  const syncDelegatedParentTask = Effect.fn("DelegatedChild.syncParentTask")(function* (
    childThreadId: ThreadId,
    options: { readonly syncRunId: RunId | undefined; readonly retry: boolean },
  ) {
    const parentThreadId = yield* appOwnedSubagentParentThreadId(projectionStore, childThreadId);
    if (parentThreadId === undefined) return;
    const finalize = finalizeAppOwnedSubagent(
      childThreadId,
      options.syncRunId === undefined ? undefined : { syncRunId: options.syncRunId },
    );
    yield* threadDispatch.withLock(
      parentThreadId,
      // A failed attempt may have committed the result before offering its wake.
      options.retry
        ? offerChildTaskDeliveries(parentThreadId, childThreadId).pipe(Effect.andThen(finalize))
        : finalize,
    );
  });
  // Only these reactions tell a parent about its child before a restart; a dropped one leaves its task running.
  const updateDelegatedParentTask = Effect.fn("DelegatedChild.updateParentTask")(function* (
    childThreadId: ThreadId,
    syncRunId?: RunId,
  ) {
    const context = {
      threadId: childThreadId,
      ...(syncRunId === undefined ? {} : { runId: syncRunId }),
    };
    yield* syncDelegatedParentTask(childThreadId, { syncRunId, retry: false }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Retrying a delegated task update for its parent", {
          ...context,
          cause,
        }).pipe(
          Effect.andThen(
            syncDelegatedParentTask(childThreadId, { syncRunId, retry: true }).pipe(
              Effect.retry({ schedule: parentTaskSyncRetry }),
              Effect.delay("1 second"),
              Effect.catchCause((cause) =>
                Effect.logWarning("Failed to update a delegated task for its parent", {
                  ...context,
                  cause,
                }),
              ),
              FiberSet.run(parentTaskSyncRetries),
            ),
          ),
        ),
      ),
    );
  });
  // Used while the terminal journal owner holds the child thread's writer lock.
  // Parent synchronization must happen after that lock is released: a delegation may
  // hold the parent while it writes child events.
  const settleDelegatedCompletion = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
    yield* finalizeDelegatedCompletionDelivery(threadId, runId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to settle a delegated completion delivery", {
          threadId,
          runId,
          cause,
        }),
      ),
    );
  });

  const startChildWorkSettlement = Effect.fn("DelegatedChild.startWorkSettlement")(function* ({
    eventSink,
    threadReactions,
    afterSequence,
  }: {
    readonly eventSink: Pick<EventSinkV2["Service"], "stream">;
    readonly threadReactions: KeyedRunner<ThreadId>;
    readonly afterSequence: number;
  }) {
    // A child whose run ends while its background tasks or its own subagents still run has no
    // result yet. When that work settles or its queue pause flips, update the parent task card.
    const settlesChildWork = makeChildWorkSettlePredicate();
    yield* Stream.mergeAll(
      (["provider-thread.updated", "subagent.updated", "thread.queue-pause-updated"] as const).map(
        (eventType) => eventSink.stream({ afterSequence, eventType }),
      ),
      { concurrency: "unbounded" },
    ).pipe(
      Stream.filter(settlesChildWork),
      Stream.runForEach((stored) =>
        threadReactions.run(
          stored.event.threadId,
          updateDelegatedParentTask(stored.event.threadId),
        ),
      ),
      Effect.forkScoped,
    );
  });

  return { settleDelegatedCompletion, updateDelegatedParentTask, startChildWorkSettlement };
});
