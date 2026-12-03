import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as ProjectionStoreModule from "../projection/ProjectionStore.ts";
import type * as ThreadViewers from "../live/ThreadViewers.ts";
import { EventSinkWriteError } from "./EventSinkErrors.ts";

export interface ProviderBatchPublication {
  readonly publish: Array<Effect.Effect<void>>;
  readonly writes: Semaphore.Semaphore;
  readonly projection: ProjectionStore.ProviderBatchProjection;
  /** The projection high-water mark, recorded once before the batch commits. */
  projectedSequence: number | undefined;
  eventCount: number;
}

export const CurrentProviderBatch = Context.Reference<ProviderBatchPublication | undefined>(
  "@exodus/server/execution/engine/commit/EventSink/CurrentProviderBatch",
  { defaultValue: () => undefined },
);

const withBatchSavepoint = <A, E, R>(
  sql: SqlClient.SqlClient,
  batch: ProviderBatchPublication,
  work: Effect.Effect<A, E, R>,
) =>
  Effect.suspend(() => {
    const publicationCount = batch.publish.length;
    const eventCount = batch.eventCount;
    const projectedSequence = batch.projectedSequence;
    const threadTouches = new Map(batch.projection.threadTouches);
    return sql.withTransaction(work).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          batch.publish.length = publicationCount;
          batch.eventCount = eventCount;
          batch.projectedSequence = projectedSequence;
          batch.projection.nodeReads.clear();
          batch.projection.threadTouches.clear();
          for (const [threadId, updatedAt] of threadTouches)
            batch.projection.threadTouches.set(threadId, updatedAt);
        }),
      ),
    );
  });

const makeCommitThenPublishNow = (sql: SqlClient.SqlClient, publishLane: Semaphore.Semaphore) =>
  Effect.fn("commitThenPublishNow")(function* <A, E, R>(
    transaction: Effect.Effect<A, E, R>,
    publish: (committed: A) => Effect.Effect<void>,
  ) {
    if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
      return yield* new EventSinkWriteError({
        eventCount: 0,
        cause: "Wrap the outer transaction in EventSink.withProviderBatch.",
      });
    }
    return yield* publishLane.withPermit(
      Effect.uninterruptibleMask((restore) =>
        sql.withTransaction(restore(transaction)).pipe(Effect.tap(publish)),
      ),
    );
  });

const makeWithProviderBatch = (
  input: {
    readonly sql: SqlClient.SqlClient;
    readonly recordProjectedSequence: (
      sequence: number,
    ) => Effect.Effect<unknown, SqlError.SqlError>;
  },
  commitThenPublishNow: ReturnType<typeof makeCommitThenPublishNow>,
) =>
  Effect.fn("orchestrationV2.EventSink.providerBatch")(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) {
    const current = yield* CurrentProviderBatch;
    if (current !== undefined) {
      return yield* current.writes
        .withPermit(
          Effect.suspend(() => {
            const nested = { ...current, writes: Semaphore.makeUnsafe(1) };
            return withBatchSavepoint(
              input.sql,
              current,
              effect.pipe(
                Effect.provideService(CurrentProviderBatch, nested),
                Effect.tap(() =>
                  Effect.sync(() => {
                    current.eventCount = nested.eventCount;
                    current.projectedSequence = nested.projectedSequence;
                  }),
                ),
              ),
            );
          }),
        )
        .pipe(
          Effect.mapError((cause) =>
            SqlError.isSqlError(cause) ? new EventSinkWriteError({ eventCount: 0, cause }) : cause,
          ),
        );
    }
    const batch: ProviderBatchPublication = {
      publish: [],
      writes: yield* Semaphore.make(1),
      eventCount: 0,
      projection: { nodeReads: new Map(), threadTouches: new Map() },
      projectedSequence: undefined,
    };
    let started = false;
    const result = yield* commitThenPublishNow(
      Effect.sync(() => {
        started = true;
      }).pipe(
        Effect.andThen(
          effect.pipe(
            Effect.provideService(CurrentProviderBatch, batch),
            Effect.provideService(
              ProjectionStoreModule.ProviderBatchProjectionState,
              batch.projection,
            ),
            Effect.tap(() =>
              ProjectionStoreModule.writeThreadTouches(
                input.sql,
                batch.projection.threadTouches,
              ).pipe(
                Effect.andThen(
                  batch.projectedSequence === undefined
                    ? Effect.void
                    : input.recordProjectedSequence(batch.projectedSequence),
                ),
              ),
            ),
          ),
        ),
      ),
      () => Effect.forEach(batch.publish, (publish) => publish, { discard: true }),
    ).pipe(
      // Normalization mutates run-local state, so only retry before its transaction body starts.
      Effect.retry({
        while: (cause) =>
          !started && SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError",
        times: 2,
      }),
      Effect.mapError((cause) =>
        SqlError.isSqlError(cause)
          ? new EventSinkWriteError({ eventCount: batch.eventCount, cause })
          : cause,
      ),
    );
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.event_count": batch.eventCount,
      "orchestration_v2.batch_writes": batch.publish.length,
    });
    return result;
  });

export const makeEventSinkProviderBatch = Effect.fn("EventSink.providerBatch")(function* (input: {
  readonly sql: SqlClient.SqlClient;
  readonly threadViewers: ThreadViewers.ThreadViewers["Service"];
  readonly recordProjectedSequence: (sequence: number) => Effect.Effect<unknown, SqlError.SqlError>;
}) {
  const publishLane = yield* Semaphore.make(1);
  const commitThenPublishNow = makeCommitThenPublishNow(input.sql, publishLane);
  const withProviderBatch = makeWithProviderBatch(input, commitThenPublishNow);

  const coordinator = yield* ProviderCommitBatch.make(
    (work) =>
      withProviderBatch(work).pipe(
        Effect.mapError((cause) =>
          ProviderCommitBatch.isCommitBatchError(cause)
            ? cause
            : new ProviderCommitBatch.CommitBatchError({ cause }),
        ),
      ),
    yield* ProviderCommitBatch.enabled,
    // Each snapshot owns a savepoint and its deferred publications within the shared commit.
    Effect.fnUntraced(function* (work: Effect.Effect<void, ProviderCommitBatch.CommitBatchError>) {
      const batch = yield* CurrentProviderBatch;
      return yield* (
        batch === undefined
          ? input.sql.withTransaction(work)
          : withBatchSavepoint(input.sql, batch, work)
      ).pipe(
        Effect.mapError((cause) =>
          ProviderCommitBatch.isCommitBatchError(cause)
            ? cause
            : new ProviderCommitBatch.CommitBatchError({ cause }),
        ),
      );
    }),
    input.threadViewers.isViewed,
  );

  const commitThenPublish = Effect.fn("commitThenPublish")(function* <A, E, R>(
    threadIds: ReadonlyArray<ThreadId>,
    transaction: Effect.Effect<A, E, R>,
    publish: (committed: A) => Effect.Effect<void>,
  ) {
    const batch = yield* CurrentProviderBatch;
    if (batch !== undefined) {
      return yield* batch.writes.withPermit(
        withBatchSavepoint(
          input.sql,
          batch,
          transaction.pipe(
            Effect.tap((committed) =>
              Effect.sync(() => {
                batch.publish.push(publish(committed));
              }),
            ),
          ),
        ),
      );
    }
    const commit = commitThenPublishNow(transaction, publish);
    return yield* Option.isSome(yield* Effect.serviceOption(input.sql.transactionService))
      ? commit
      : coordinator.barrier(commit, threadIds);
  });

  return { commitThenPublish, withProviderBatch, coordinator };
});
