import { CommandId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import { backgroundWorkHoldsCompletion } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import type { EventSinkV2 } from "../../commit/EventSink.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ThreadCommandExecutor } from "../../commit/ThreadCommandExecutor.ts";
import type { makeCommandRouter } from "./commandRouter.ts";
import { appOwnedSubagentParentThreadId } from "../delegation/delegationRequests.ts";
import {
  delegatedTaskTerminalStatus,
  type SubagentFinalizationDeps,
} from "../delegation/subagentFinalization.ts";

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

// The layer span covers subscription startup. Each reaction owns its processing span.
export const startOrchestratorReactions = Effect.fnUntraced(function* ({
  projectionStore,
  eventSink,
  threadDispatch,
  dispatchWithReceiptEffect,
  router: {
    finalizeAppOwnedSubagent,
    offerChildTaskDeliveries,
    retryContinuationStart,
    finalizeDelegatedCompletionDelivery,
    releaseUnattendedHolds,
    requeueUnreadSteers,
    startNextQueuedRun,
  },
}: {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly eventSink: EventSinkV2["Service"];
  readonly threadDispatch: ThreadCommandExecutor["Service"];
  readonly dispatchWithReceiptEffect: SubagentFinalizationDeps["dispatchWithReceiptEffect"];
  readonly router: Pick<
    ReturnType<typeof makeCommandRouter>,
    | "finalizeAppOwnedSubagent"
    | "offerChildTaskDeliveries"
    | "retryContinuationStart"
    | "finalizeDelegatedCompletionDelivery"
    | "releaseUnattendedHolds"
    | "requeueUnreadSteers"
    | "startNextQueuedRun"
  >;
}) {
  const parentTaskSyncRetries = yield* FiberSet.make();
  const syncDelegatedParentTask = Effect.fn("Orchestrator.syncDelegatedParentTask")(function* (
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
  const updateDelegatedParentTask = Effect.fn("Orchestrator.updateDelegatedParentTask")(function* (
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
  const handleRunUpdate = Effect.fn("Orchestrator.handleRunUpdate")(
    function* (stored: OrchestrationV2StoredEvent) {
      if (stored.event.type !== "run.updated") return;
      const threadId = stored.event.threadId;
      const run = stored.event.payload;
      // Take parent and child locks sequentially, never nested: delegation holds the parent
      // while writing child events, so nesting parent inside child would invert the order.
      // The keyed semaphores are neither reentrant nor deadlock-aware.
      if (delegatedTaskTerminalStatus(run.status) !== null) {
        // Before the parent hears of the failure: a pending continuation keeps the task open.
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
        yield* threadDispatch
          .withLock(threadId, finalizeDelegatedCompletionDelivery(threadId, run.id))
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to settle a delegated completion delivery", {
                threadId,
                runId: run.id,
                cause,
              }),
            ),
          );
        yield* threadDispatch
          .withLock(
            threadId,
            (run.status === "completed"
              ? releaseUnattendedHolds(threadId, run.id)
              : Effect.void
            ).pipe(
              Effect.andThen(
                requeueUnreadSteers(threadId, [run.id]).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Failed to read unread steers", { threadId, cause }),
                  ),
                ),
              ),
              Effect.andThen(
                startNextQueuedRun(threadId, {
                  endedRunId: run.id,
                  ...(run.status === "failed" ? { failedRunId: run.id } : {}),
                }),
              ),
            ),
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to start the next queued V2 run", { threadId, cause }),
            ),
          );
      }
      yield* updateDelegatedParentTask(threadId, run.id);
    },
    (effect, stored) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to react to V2 run update", {
            threadId: stored.event.threadId,
            sequence: stored.sequence,
            cause,
          }),
        ),
      ),
  );

  // One thread's reactions run in event order; a reaction waiting on one thread's lock must
  // not hold up another thread's.
  const threadReactions = yield* KeyedLock.makeRunner<ThreadId>();

  // Projections already contain historical terminals; replaying them delays startup queue promotion with database size.
  const terminalEventsAfterSequence = yield* eventSink.latestSequence().pipe(Effect.orDie);
  // Filter run updates before buffering so blocked queue promotion does not retain unrelated tool bodies.
  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "run.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "run.updated" &&
          (!String(stored.commandId).startsWith("command:runtime-reconcile:") ||
            (stored.event.payload.delegatedTaskId !== undefined &&
              stored.event.payload.status === "queued" &&
              stored.event.payload.queueHeld === true)) &&
          ((stored.event.payload.delegatedTaskId !== undefined &&
            (stored.event.payload.status === "queued" ||
              stored.event.payload.status === "starting" ||
              stored.event.payload.status === "waiting")) ||
            stored.event.payload.status === "completed" ||
            stored.event.payload.status === "interrupted" ||
            stored.event.payload.status === "failed" ||
            stored.event.payload.status === "cancelled" ||
            stored.event.payload.status === "rolled_back"),
      ),
      Stream.runForEach((stored) =>
        threadReactions.run(stored.event.threadId, handleRunUpdate(stored)),
      ),
      Effect.forkScoped,
    );

  const deliverDeferredSteers = Effect.fn("Orchestrator.deliverDeferredSteers")(
    function* (stored: OrchestrationV2StoredEvent) {
      if (stored.event.type !== "provider-turn.updated") return;
      const threadId = stored.event.threadId;
      const turn = stored.event.payload;
      const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["queued", "running"],
      });
      const run = projection.runs.find(
        (candidate) =>
          candidate.activeAttemptId === turn.runAttemptId && candidate.status === "running",
      );
      if (run === undefined) return;
      const pending = projection.runs
        .filter((queued) => queued.status === "queued" && queued.steerWhenReadyRunId === run.id)
        .toSorted((left, right) => left.ordinal - right.ordinal);
      for (const queued of pending) {
        yield* dispatchWithReceiptEffect({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make(
            `command:deferred-steer:${queued.id}:${run.id}:${turn.runAttemptId}`,
          ),
          threadId,
          queuedRunId: queued.id,
          expectedRevision: queued.queueRevision ?? 0,
          targetRunId: run.id,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to deliver a deferred steer", {
              threadId,
              runId: queued.id,
              cause,
            }),
          ),
        );
      }
    },
    (effect, stored) => threadDispatch.withLock(stored.event.threadId, effect),
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to deliver deferred steering", { cause }),
    ),
    (effect, stored) => threadReactions.run(stored.event.threadId, effect),
  );

  yield* eventSink
    .stream({ afterSequence: terminalEventsAfterSequence, eventType: "provider-turn.updated" })
    .pipe(
      Stream.filter(
        (stored) =>
          stored.event.type === "provider-turn.updated" &&
          stored.event.payload.status === "running",
      ),
      Stream.runForEach(deliverDeferredSteers),
      Effect.forkScoped,
    );

  // A child whose run ends while its background tasks or its own subagents still run has no
  // result yet. When that work settles or its queue pause flips, update the parent task card.
  const settlesChildWork = makeChildWorkSettlePredicate();
  yield* Stream.mergeAll(
    (["provider-thread.updated", "subagent.updated", "thread.queue-pause-updated"] as const).map(
      (eventType) => eventSink.stream({ afterSequence: terminalEventsAfterSequence, eventType }),
    ),
    { concurrency: "unbounded" },
  ).pipe(
    Stream.filter(settlesChildWork),
    Stream.runForEach((stored) =>
      threadReactions.run(stored.event.threadId, updateDelegatedParentTask(stored.event.threadId)),
    ),
    Effect.forkScoped,
  );
});
