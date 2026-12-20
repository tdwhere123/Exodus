import type { RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Run, OrchestrationV2StoredEvent } from "@exodus/contracts/execution";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";

import type { CommandJournal } from "../commandJournal.ts";
import type { EventSinkV2Error } from "../commandJournalErrors.ts";
import { startDeferredSteerWake, type CommitDeferredSteer } from "./deferredSteerWake.ts";
import type { makeBindingQueue } from "./queueProgress.ts";
import { isActiveRun } from "./queueOrder.ts";

// Persistence and delegation supply effects; the kernel owns their ordering and live tails.
interface BindingQueueLifecyclePorts<ReadError, RetryError, SettlementError, QueueError> {
  readonly readSteerRuns: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Run>, ReadError>;
  readonly eventSink: Pick<CommandJournal, "latestSequence"> & {
    readonly stream: (input?: {
      readonly afterSequence?: number;
      readonly eventType?: OrchestrationV2StoredEvent["event"]["type"];
    }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
  };
  readonly locks: Pick<KeyedLock.KeyedLock<ThreadId>, "withLock">;
  readonly queue: Pick<ReturnType<typeof makeBindingQueue<QueueError>>, "advanceAfterTerminal">;
  readonly retryContinuationStart: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<unknown, RetryError>;
  readonly childSettlement: {
    readonly settleDelegatedCompletion: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<void, SettlementError>;
    readonly updateDelegatedParentTask: (threadId: ThreadId, runId?: RunId) => Effect.Effect<void>;
    readonly startChildWorkSettlement: (input: {
      readonly eventSink: BindingQueueLifecyclePorts<
        ReadError,
        RetryError,
        SettlementError,
        QueueError
      >["eventSink"];
      readonly threadReactions: KeyedLock.KeyedRunner<ThreadId>;
      readonly afterSequence: number;
    }) => Effect.Effect<void, never, Scope.Scope>;
  };
  readonly commitSteer: CommitDeferredSteer;
}

function isTerminal(run: OrchestrationV2Run): boolean {
  return run.status !== "queued" && !isActiveRun(run);
}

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
    isTerminal(run) ||
    (run.delegatedTaskId !== undefined &&
      (run.status === "queued" || run.status === "starting" || run.status === "waiting"))
  );
}

export const startBindingQueueLifecycle = Effect.fn("BindingQueue.startLifecycle")(function* <
  ReadError,
  RetryError,
  SettlementError,
  QueueError,
>({
  readSteerRuns,
  eventSink,
  locks,
  queue,
  retryContinuationStart,
  childSettlement,
  commitSteer,
}: BindingQueueLifecyclePorts<ReadError, RetryError, SettlementError, QueueError>) {
  const handleRunUpdate = Effect.fn("BindingQueue.handleRunUpdate")(
    function* ({ event: { threadId, payload: run } }: StoredRunUpdate) {
      if (isTerminal(run)) {
        // A pending restart continuation must be visible before the parent hears of the failure.
        if (run.status === "failed" && run.restartContinuationOfRunId !== undefined) {
          yield* locks.withLock(threadId, retryContinuationStart(threadId, run.id)).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Failed to schedule a restart continuation retry", {
                threadId,
                runId: run.id,
                cause,
              }),
            ),
          );
        }
        yield* locks.withLock(
          threadId,
          childSettlement.settleDelegatedCompletion(threadId, run.id),
        );
        yield* locks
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
    readRuns: readSteerRuns,
    events: eventSink.stream({ afterSequence, eventType: "provider-turn.updated" }),
    locks,
    threadReactions,
    commitSteer,
  });
  yield* childSettlement.startChildWorkSettlement({ eventSink, threadReactions, afterSequence });
});
