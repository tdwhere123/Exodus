import {
  OrchestrationV2GetThreadProjectionError,
  type OrchestrationV2ThreadStreamItem,
} from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { dedupeSnapshotBodies } from "@exodus/shared/orchestrationV2DedupedBodies";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { coalesceLiveUpdatedEvents, coalesceThreadLiveStream } from "./threadUpdates.ts";
import {
  buildBoundedThreadStreamSnapshot,
  decideThreadResume,
  isThreadReplayRawPayloadSafe,
  threadReplayEncodedBytes,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
} from "../../../execution/engine/streams/ThreadStream.ts";
import {
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "../../../execution/engine/history/threadHistoryPaging.ts";
import { EventSinkV2 } from "../../../execution/engine/commit/EventSink.ts";
import { OrchestratorDomainEventStreamError } from "../../../execution/engine/commands/router/errors.ts";
import { ProjectionStoreV2 } from "../../../execution/engine/projection/ProjectionStore.ts";
import {
  makeLiveBodyDeduper,
  projectDomainEventForWire,
  projectThreadProjectionForWire,
  threadStreamEventItem,
} from "../../../execution/engine/history/WireProjection.ts";
import * as OrchestrationEventStore from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { rpcInitialItems } from "../session/rpcInitialItems.ts";

export interface SubscribeOrchestrationV2ThreadInput {
  readonly threadId: ThreadId;
  readonly viewer?: boolean;
  readonly afterSequence?: number | undefined;
  readonly requestCompletionMarker?: boolean | undefined;
  readonly acceptBoundedSnapshot?: boolean | undefined;
  readonly acceptDeferredWork?: boolean | undefined;
  readonly acceptCompactTurnItems?: boolean | undefined;
  readonly acceptDedupedBodies?: boolean | undefined;
  readonly acceptCompactIds?: boolean | undefined;
}

function threadSnapshotWindow(input: SubscribeOrchestrationV2ThreadInput) {
  if (input.acceptBoundedSnapshot !== true) return undefined;
  return {
    rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
    deferWork: input.acceptDeferredWork === true,
    userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
  };
}

// Replay negotiation runs inside the ws.orchestrationV2.subscribeThread span.
const resumeThreadFromCursor = Effect.fnUntraced(function* (input: {
  readonly request: SubscribeOrchestrationV2ThreadInput;
  readonly afterSequence: number;
  readonly projections: Pick<ProjectionStoreV2["Service"], "getThreadShell">;
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
  readonly loadReplayThrough: (
    afterSequence: number,
    throughSequence: number,
  ) => Effect.Effect<
    Array<Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>>,
    OrchestrationV2GetThreadProjectionError
  >;
  readonly snapshotThenLive: () => Effect.Effect<
    Stream.Stream<OrchestrationV2ThreadStreamItem, OrchestrationV2GetThreadProjectionError>,
    OrchestrationV2GetThreadProjectionError
  >;
  readonly completionMarker: Stream.Stream<OrchestrationV2ThreadStreamItem>;
  readonly eventStreamFrom: (
    afterSequence: number,
  ) => Stream.Stream<OrchestrationV2ThreadStreamItem, OrchestrationV2GetThreadProjectionError>;
  readonly withLiveDedupe: <E, R>(
    stream: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
  ) => Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>;
}) {
  const { request, afterSequence, projections, applicationEvents } = input;
  const highWater = yield* applicationEvents.latestAgentSequence(request.threadId).pipe(
    Effect.mapError(
      (cause) =>
        new OrchestrationV2GetThreadProjectionError({
          threadId: request.threadId,
          message: `Failed to prepare orchestration V2 thread ${request.threadId} replay`,
          cause,
        }),
    ),
  );
  const prunedThrough = yield* applicationEvents.prunedThroughSequence.pipe(
    Effect.mapError(
      (cause) =>
        new OrchestrationV2GetThreadProjectionError({
          threadId: request.threadId,
          message: `Failed to prepare orchestration V2 thread ${request.threadId} replay`,
          cause,
        }),
    ),
  );
  // An idle thread's cursor sits at its own high-water: nothing was missed, so replay nothing.
  if (afterSequence > highWater || (afterSequence < highWater && afterSequence < prunedThrough)) {
    return yield* input.snapshotThenLive();
  }
  const stats = yield* applicationEvents
    .getAgentReplayStats({
      threadId: request.threadId,
      afterSequence,
      throughSequence: highWater,
      maxEvents: THREAD_RESUME_MAX_REPLAY_EVENTS,
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetThreadProjectionError({
            threadId: request.threadId,
            message: `Failed to measure orchestration V2 thread ${request.threadId} replay`,
            cause,
          }),
      ),
    );
  // Bound stored and projected payload bytes separately; neither bounds process memory.
  if (
    stats.eventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    !isThreadReplayRawPayloadSafe(stats.rawPayloadBytes)
  ) {
    return yield* input.snapshotThenLive();
  }
  if (stats.hasCreateEvent) {
    const shell = yield* projections.getThreadShell(request.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new OrchestrationV2GetThreadProjectionError({
            threadId: request.threadId,
            message: `Failed to locate recreated orchestration V2 thread ${request.threadId}`,
            cause,
          }),
      ),
    );
    // Retained creation events may describe deleted threads; replace replay only if a snapshot exists.
    if (shell !== null) return yield* input.snapshotThenLive();
  }
  const replayed = yield* input.loadReplayThrough(afterSequence, highWater);
  // Pruning publishes its boundary before deleting, so a pass during the read shows up here.
  if (
    afterSequence < highWater &&
    afterSequence <
      (yield* applicationEvents.prunedThroughSequence.pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: request.threadId,
              message: `Failed to prepare orchestration V2 thread ${request.threadId} replay`,
              cause,
            }),
        ),
      ))
  ) {
    return yield* input.snapshotThenLive();
  }
  const replay = coalesceLiveUpdatedEvents(replayed);
  const plan = decideThreadResume({
    afterSequence,
    highWater,
    replayEventCount: replay.length,
    replayEncodedBytes: threadReplayEncodedBytes(replay),
  });
  if (plan.mode === "snapshot") {
    return yield* input.snapshotThenLive();
  }
  return rpcInitialItems(replay).pipe(
    Stream.concat(input.completionMarker),
    Stream.concat(input.eventStreamFrom(highWater)),
    input.withLiveDedupe,
  );
});

export const subscribeOrchestrationV2Thread = Effect.fn("ws.orchestrationV2.subscribeThread")(
  function* (input: SubscribeOrchestrationV2ThreadInput) {
    const events = yield* EventSinkV2;
    const projections = yield* ProjectionStoreV2;
    const dedupeBodies = input.acceptDedupedBodies === true;
    // Replay, snapshot, and live tail share one deduper: it must see every delivered record.
    const withLiveDedupe = <E, R>(stream: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>) =>
      dedupeBodies ? Stream.suspend(() => Stream.map(stream, makeLiveBodyDeduper())) : stream;
    const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;

    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.thread_id": input.threadId,
    });
    const eventStreamFrom = (afterSequence: number) =>
      events
        .stream({
          threadId: input.threadId,
          afterSequence,
          bounded: true,
          viewer: input.viewer === true,
        })
        .pipe(
          Stream.map(threadStreamEventItem),
          coalesceThreadLiveStream,
          Stream.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed while streaming orchestration V2 thread ${input.threadId}`,
                cause: new OrchestratorDomainEventStreamError({ cause }),
              }),
          ),
        );

    const loadReplayThrough = (afterSequence: number, throughSequence: number) =>
      applicationEvents
        .readAgentEvents({
          threadId: input.threadId,
          afterSequence,
          throughSequence,
          limit: THREAD_RESUME_MAX_REPLAY_EVENTS + 1,
          // Downgrades can leave unknown rows; skip them and resume live from highWater so later events survive.
          skipUnknownEventTypes: true,
        })
        .pipe(
          Stream.map((stored) => ({
            kind: "event" as const,
            sequence: stored.sequence,
            event: projectDomainEventForWire(stored.event),
          })),
          Stream.runCollect,
          Effect.map((items) => Array.from(items)),
          Effect.mapError(
            (cause) =>
              new OrchestrationV2GetThreadProjectionError({
                threadId: input.threadId,
                message: `Failed while replaying orchestration V2 thread ${input.threadId}`,
                cause,
              }),
          ),
        );

    const completionMarker =
      input.requestCompletionMarker === true
        ? Stream.make({ kind: "synchronized" as const })
        : Stream.empty;

    const snapshotThenLive = Effect.fn("ws.orchestrationV2.threadSnapshotThenLive")(function* () {
      const snapshotWindow = threadSnapshotWindow(input);
      const snapshot = yield* (
        snapshotWindow === undefined
          ? projections.getThreadSnapshot(input.threadId)
          : projections.getThreadSnapshotWindow(input.threadId, snapshotWindow)
      ).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestrationV2GetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed to load orchestration V2 thread ${input.threadId}`,
              cause,
            }),
        ),
      );
      const { snapshotSequence } = snapshot;
      const snapshotItem =
        snapshotWindow !== undefined
          ? buildBoundedThreadStreamSnapshot({
              ...snapshot,
              compactTurnItems: input.acceptCompactTurnItems === true,
              dedupeBodies,
              compactIds: input.acceptCompactIds === true,
            })
          : (() => {
              const projection = projectThreadProjectionForWire(snapshot.projection);
              return {
                kind: "snapshot" as const,
                snapshotSequence,
                projection: dedupeBodies ? dedupeSnapshotBodies(projection) : projection,
              };
            })();
      return rpcInitialItems([snapshotItem]).pipe(
        Stream.concat(completionMarker),
        Stream.concat(eventStreamFrom(snapshotSequence)),
        withLiveDedupe,
      );
    });

    // Subscribe before reading persisted events to retain concurrent publishes; clients dedupe overlap by sequence.
    if (input.afterSequence !== undefined) {
      return yield* resumeThreadFromCursor({
        request: input,
        afterSequence: input.afterSequence,
        projections,
        applicationEvents,
        loadReplayThrough,
        snapshotThenLive,
        completionMarker,
        eventStreamFrom,
        withLiveDedupe,
      });
    }

    return yield* snapshotThenLive();
  },
);
