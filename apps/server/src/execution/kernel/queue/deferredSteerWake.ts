import { CommandId, type RunAttemptId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Run, OrchestrationV2StoredEvent } from "@exodus/contracts/execution";
import type { KeyedLock, KeyedRunner } from "@exodus/shared/KeyedLock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { PlannedWriteCommand } from "../writeAuthority.ts";
import type { OrchestratorV2Error } from "../commandErrors.ts";
import { queuedRunsInDeliveryOrder } from "./queueOrder.ts";

export type CommitDeferredSteer = (
  command: Extract<PlannedWriteCommand, { readonly type: "queued-message.promote-to-steer" }>,
) => Effect.Effect<unknown, OrchestratorV2Error>;

// The committed running turn is available before the driver ACK. Keep this on the shared
// journal cursor and thread lane, never on an in-process provider callback.
export const startDeferredSteerWake = Effect.fn("BindingQueue.startDeferredSteerWake")(function* <
  ReadError,
  StreamError,
>({
  readRuns,
  events,
  locks,
  threadReactions,
  commitSteer,
}: {
  readonly readRuns: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Run>, ReadError>;
  readonly events: Stream.Stream<OrchestrationV2StoredEvent, StreamError>;
  readonly locks: Pick<KeyedLock<ThreadId>, "withLock">;
  readonly threadReactions: KeyedRunner<ThreadId>;
  // Commits a queue revision and its receipt without reacquiring the thread lock.
  readonly commitSteer: CommitDeferredSteer;
}) {
  const deliverDeferredSteers = Effect.fn("BindingQueue.deliverDeferredSteers")(
    function* (threadId: ThreadId, attemptId: RunAttemptId | null) {
      const runs = yield* readRuns(threadId);
      const run = runs.find(
        (candidate) => candidate.activeAttemptId === attemptId && candidate.status === "running",
      );
      if (run === undefined) return;
      const pending = queuedRunsInDeliveryOrder({ runs }).filter(
        (queued) => queued.steerWhenReadyRunId === run.id,
      );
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
    (effect, threadId) => locks.withLock(threadId, effect),
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to deliver deferred steering", { cause }),
    ),
    (effect, threadId) => threadReactions.run(threadId, effect),
  );

  yield* events.pipe(
    Stream.runForEach(({ event }) =>
      event.type === "provider-turn.updated" && event.payload.status === "running"
        ? deliverDeferredSteers(event.threadId, event.payload.runAttemptId)
        : Effect.void,
    ),
    Effect.forkScoped,
  );
});
