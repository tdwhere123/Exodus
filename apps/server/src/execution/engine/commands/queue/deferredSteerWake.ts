import { CommandId, type RunAttemptId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type { KeyedRunner } from "@exodus/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { EventSinkV2 } from "../../commit/EventSink.ts";
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { RunControlCommand } from "../../../kernel/commandPlan.ts";
import type { OrchestratorV2Error } from "../../../kernel/commandErrors.ts";

export type CommitDeferredSteer = (
  command: Extract<RunControlCommand, { readonly type: "queued-message.promote-to-steer" }>,
) => Effect.Effect<unknown, OrchestratorV2Error>;

// The committed running turn is available before the driver ACK. Keep this on the shared
// journal cursor and thread lane, never on an in-process provider callback.
export const startDeferredSteerWake = Effect.fn("BindingQueue.startDeferredSteerWake")(function* ({
  projectionStore,
  eventSink,
  threadDispatch,
  threadReactions,
  afterSequence,
  commitSteer,
}: {
  readonly projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadRecords">;
  readonly eventSink: Pick<EventSinkV2["Service"], "stream">;
  readonly threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">;
  readonly threadReactions: KeyedRunner<ThreadId>;
  readonly afterSequence: number;
  // Commits a queue revision and its receipt without reacquiring the thread lock.
  readonly commitSteer: CommitDeferredSteer;
}) {
  const deliverDeferredSteers = Effect.fn("BindingQueue.deliverDeferredSteers")(
    function* (threadId: ThreadId, attemptId: RunAttemptId | null) {
      const projection = yield* projectionStore.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["queued", "running"],
      });
      const run = projection.runs.find(
        (candidate) => candidate.activeAttemptId === attemptId && candidate.status === "running",
      );
      if (run === undefined) return;
      const pending = projection.runs
        .filter((queued) => queued.status === "queued" && queued.steerWhenReadyRunId === run.id)
        .toSorted((left, right) => left.ordinal - right.ordinal);
      for (const queued of pending) {
        yield* commitSteer({
          type: "queued-message.promote-to-steer",
          commandId: CommandId.make(`command:deferred-steer:${queued.id}:${run.id}:${attemptId}`),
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
    (effect, threadId) => threadDispatch.withLock(threadId, effect),
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to deliver deferred steering", { cause }),
    ),
    (effect, threadId) => threadReactions.run(threadId, effect),
  );

  yield* eventSink.stream({ afterSequence, eventType: "provider-turn.updated" }).pipe(
    Stream.runForEach(({ event }) =>
      event.type === "provider-turn.updated" && event.payload.status === "running"
        ? deliverDeferredSteers(event.threadId, event.payload.runAttemptId)
        : Effect.void,
    ),
    Effect.forkScoped,
  );
});
