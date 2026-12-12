import type { ApplicationStoredEvent } from "@exodus/contracts/protocol/projection";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { awaitStartupRecovery } from "../../execution/recovery/startupBarriers.ts";
import * as scheduledWork from "../../platform/clock/scheduledWork.ts";
import type { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";

/**
 * Registers an event-driven sweep loop backed by `Scheduler`/`DueHint` when available
 * or a `Queue.sliding(1)` wakeup loop when running standalone, parking with zero ticks
 * once `sweep` returns `false`.
 */
export const registerIdleSweep = Effect.fn("WorkReconciler.registerIdleSweep")(function* <
  E,
  R,
>(input: {
  readonly name: string;
  readonly intervalMs: number;
  readonly errorMessage: string;
  readonly deferStandaloneDelivery?: boolean;
  readonly sweep: Effect.Effect<boolean, E, R>;
}): Effect.fn.Return<Effect.Effect<void>, never, Scope.Scope | R> {
  const runSweep = input.sweep.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterruptsOnly(cause),
      (cause) => Effect.logWarning(input.errorMessage, cause).pipe(Effect.as(true)),
    ),
  );
  const scheduled = yield* scheduledWork.registerIdle({
    name: input.name,
    intervalMs: input.intervalMs,
    fallback: "none",
    sweep: runSweep,
  });
  if (scheduled.installed) {
    return scheduled.noteActive;
  }
  const wakes = yield* Queue.sliding<void>(1);
  yield* Effect.forkScoped(
    Effect.gen(function* () {
      let active = yield* runSweep;
      return yield* Effect.forever(
        Effect.gen(function* () {
          if (!active) {
            yield* Queue.take(wakes);
          }
          if (input.deferStandaloneDelivery) {
            // Debounce notice delivery without delaying startup or letting a commit bypass
            // the retry interval. A sweep sees any commits that preceded this boundary.
            yield* Effect.sleep(Duration.millis(input.intervalMs));
            yield* Queue.clear(wakes);
          } else if (active) {
            yield* Queue.take(wakes).pipe(
              Effect.timeoutOption(Duration.millis(input.intervalMs)),
              Effect.asVoid,
            );
          }
          active = yield* runSweep;
        }),
      );
    }),
  );
  return Queue.offer(wakes, undefined).pipe(Effect.asVoid);
});

export const sweepUnresolvedAttempts = Effect.fn("WorkReconciler.sweepUnresolved")(function* <E, R>(
  settle: (threadId: ThreadId) => Effect.Effect<void, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* awaitStartupRecovery;
  const unresolved = yield* sql<{ readonly threadId: ThreadId }>`
    SELECT snapshot.thread_id AS threadId
    FROM exodus_work_attempts attempt
    JOIN exodus_execution_snapshots snapshot ON snapshot.snapshot_id = attempt.execution_snapshot_id
    WHERE attempt.phase <> 'result_committed' AND snapshot.run_id IS NOT NULL
  `;
  for (const row of unresolved) {
    yield* settle(row.threadId).pipe(
      Effect.catch((cause) => Effect.logWarning("Worker Run reconciliation failed", cause)),
    );
  }
});

export const sweepCancelledAttempts = Effect.fn("WorkReconciler.sweepCancelled")(function* <E, R>(
  settle: (threadId: ThreadId) => Effect.Effect<void, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* awaitStartupRecovery;
  const pending = yield* sql<{ readonly threadId: ThreadId }>`
    SELECT snapshot.thread_id AS threadId
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items item ON item.work_item_id = attempt.work_item_id
    JOIN exodus_execution_snapshots snapshot
      ON snapshot.snapshot_id = attempt.execution_snapshot_id
    WHERE item.status = 'cancelled'
      AND attempt.phase <> 'result_committed'
      AND snapshot.run_id IS NOT NULL
  `;
  if (pending.length === 0) return false;
  for (const row of pending) {
    yield* settle(row.threadId).pipe(
      Effect.catch((cause) => Effect.logWarning("Cancelled worker stop will be retried", cause)),
    );
  }
  const remaining = yield* sql<{ readonly active: number }>`
    SELECT 1 AS active
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items item ON item.work_item_id = attempt.work_item_id
    JOIN exodus_execution_snapshots snapshot
      ON snapshot.snapshot_id = attempt.execution_snapshot_id
    WHERE item.status = 'cancelled'
      AND attempt.phase <> 'result_committed'
      AND snapshot.run_id IS NOT NULL
    LIMIT 1
  `;
  return remaining.length > 0;
});

// Only identifiers are needed to reconcile against the current durable projection.
function workerSignal(stored: ApplicationStoredEvent) {
  const { sequence } = stored;
  const event = "event" in stored ? stored.event : null;
  switch (event?.type) {
    case "run.created":
    case "run.updated":
      return { sequence, threadId: event.threadId, confirmedOnly: false };
    case "runtime-request.updated":
      return { sequence, threadId: event.threadId, confirmedOnly: true };
    case "subagent.updated":
      if (
        event.payload.origin === "app_owned" &&
        (event.payload.completionWake === "always" || event.payload.completionWake === "never")
      ) {
        return { sequence, threadId: event.payload.childThreadId, confirmedOnly: true };
      }
  }
  return { sequence, threadId: null, confirmedOnly: false };
}

export const observeWorkerRunEvents = Effect.fn("WorkReconciler.observeWorkerRunEvents")(function* <
  E,
  R,
>(
  events: OrchestrationEventStore["Service"],
  afterSequence: number,
  reconcile: (threadId: ThreadId, confirmedOnly: boolean) => Effect.Effect<void, E, R>,
) {
  let cursor = afterSequence;
  yield* Effect.suspend(() =>
    Stream.runForEach(
      events.streamProjectedApplicationEvents({ afterSequence: cursor, project: workerSignal }),
      Effect.fn("WorkReconciler.consumeApplicationEvent")(function* (signal) {
        if (signal.threadId !== null) yield* reconcile(signal.threadId, signal.confirmedOnly);
        // Reopen from the last handled sequence, never from the failed event or a new high water.
        cursor = signal.sequence;
      }),
    ),
  ).pipe(
    Effect.tapError((cause) => Effect.logWarning("Worker event stream will resume", cause)),
    Effect.retry(Schedule.spaced("1 second")),
  );
});
