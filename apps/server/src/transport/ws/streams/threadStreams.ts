import {
  ExecutionGetThreadProjectionError,
  type ExecutionSubscribeThreadInput,
  type ExecutionThreadStreamItem,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { coalesceLiveUpdatedEvents, coalesceThreadLiveStream } from "./threadUpdates.ts";
import {
  buildBoundedThreadStreamSnapshot,
  decideThreadResume,
  isThreadReplayRawPayloadSafe,
  threadReplayEncodedBytes,
  THREAD_RESUME_MAX_REPLAY_EVENTS,
} from "../../../execution/streams/ThreadStream.ts";
import {
  THREAD_HISTORY_PAGE_POLICY,
  THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
} from "../../../execution/history/threadHistoryPaging.ts";
import { EventSinkV2 } from "../../../execution/commit/EventSink.ts";
import { OrchestratorDomainEventStreamError } from "../../../execution/kernel/commandErrors.ts";
import { ProjectionStoreV2 } from "../../../execution/projection/ProjectionStore.ts";
import {
  makeLiveBodyDeduper,
  projectDomainEventForWire,
  threadStreamEventItem,
} from "../../../execution/history/WireProjection.ts";
import * as OrchestrationEventStore from "../../../platform/sqlite/OrchestrationEventStore.ts";
import { rpcInitialItems } from "../session/rpcInitialItems.ts";

const threadReplayError = (
  threadId: ExecutionSubscribeThreadInput["threadId"],
  message: string,
  cause: unknown,
) => new ExecutionGetThreadProjectionError({ threadId, message, cause });

const readPrunedThrough = (
  threadId: ExecutionSubscribeThreadInput["threadId"],
  applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"],
) =>
  applicationEvents.prunedThroughSequence.pipe(
    Effect.mapError((cause) =>
      threadReplayError(
        threadId,
        `Failed to prepare orchestration V2 thread ${threadId} replay`,
        cause,
      ),
    ),
  );

// Replay negotiation runs inside the ws.execution.subscribeThread span.
const canReplayThreadFromCursor = Effect.fnUntraced(function* (input: {
  readonly threadId: ExecutionSubscribeThreadInput["threadId"];
  readonly afterSequence: number;
  readonly highWater: number;
  readonly projections: Pick<ProjectionStoreV2["Service"], "getThreadShell">;
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
}) {
  const { threadId, afterSequence, highWater, projections, applicationEvents } = input;
  const prunedThrough = yield* readPrunedThrough(threadId, applicationEvents);
  // An idle thread's cursor sits at its own high-water: nothing was missed, so replay nothing.
  if (afterSequence > highWater || (afterSequence < highWater && afterSequence < prunedThrough)) {
    return false;
  }
  const stats = yield* applicationEvents
    .getAgentReplayStats({
      threadId,
      afterSequence,
      throughSequence: highWater,
      maxEvents: THREAD_RESUME_MAX_REPLAY_EVENTS,
    })
    .pipe(
      Effect.mapError((cause) =>
        threadReplayError(
          threadId,
          `Failed to measure orchestration V2 thread ${threadId} replay`,
          cause,
        ),
      ),
    );
  // Bound stored and projected payload bytes separately; neither bounds process memory.
  if (
    stats.eventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    !isThreadReplayRawPayloadSafe(stats.rawPayloadBytes)
  ) {
    return false;
  }
  if (stats.hasCreateEvent) {
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(
        Effect.mapError((cause) =>
          threadReplayError(
            threadId,
            `Failed to locate recreated orchestration V2 thread ${threadId}`,
            cause,
          ),
        ),
      );
    // Retained creation events may describe deleted threads; replace replay only if a snapshot exists.
    if (shell !== null) return false;
  }
  return true;
});

// Replay negotiation runs inside the ws.execution.subscribeThread span.
const resumeThreadFromCursor = Effect.fnUntraced(function* (input: {
  readonly request: ExecutionSubscribeThreadInput;
  readonly afterSequence: number;
  readonly projections: Pick<ProjectionStoreV2["Service"], "getThreadShell">;
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
  readonly loadReplayThrough: (
    afterSequence: number,
    throughSequence: number,
  ) => Effect.Effect<
    Array<Extract<ExecutionThreadStreamItem, { readonly kind: "event" }>>,
    ExecutionGetThreadProjectionError
  >;
  readonly snapshotThenLive: () => Effect.Effect<
    Stream.Stream<ExecutionThreadStreamItem, ExecutionGetThreadProjectionError>,
    ExecutionGetThreadProjectionError
  >;
  readonly completionMarker: Stream.Stream<ExecutionThreadStreamItem>;
  readonly eventStreamFrom: (
    afterSequence: number,
  ) => Stream.Stream<ExecutionThreadStreamItem, ExecutionGetThreadProjectionError>;
  readonly withLiveDedupe: <E, R>(
    stream: Stream.Stream<ExecutionThreadStreamItem, E, R>,
  ) => Stream.Stream<ExecutionThreadStreamItem, E, R>;
}) {
  const { request, afterSequence, projections, applicationEvents } = input;
  const highWater = yield* applicationEvents
    .latestAgentSequence(request.threadId)
    .pipe(
      Effect.mapError((cause) =>
        threadReplayError(
          request.threadId,
          `Failed to prepare orchestration V2 thread ${request.threadId} replay`,
          cause,
        ),
      ),
    );
  const eligible = yield* canReplayThreadFromCursor({
    threadId: request.threadId,
    afterSequence,
    highWater,
    projections,
    applicationEvents,
  });
  if (!eligible) return yield* input.snapshotThenLive();
  const replayed = yield* input.loadReplayThrough(afterSequence, highWater);
  // Pruning publishes its boundary before deleting, so a pass during the read shows up here.
  if (
    afterSequence < highWater &&
    afterSequence < (yield* readPrunedThrough(request.threadId, applicationEvents))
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

export const subscribeExecutionThread = Effect.fn("ws.execution.subscribeThread")(function* (
  input: ExecutionSubscribeThreadInput,
) {
  const events = yield* EventSinkV2;
  const projections = yield* ProjectionStoreV2;
  // Replay, snapshot, and live tail share one deduper: it must see every delivered record.
  const withLiveDedupe = <E, R>(stream: Stream.Stream<ExecutionThreadStreamItem, E, R>) =>
    Stream.suspend(() => Stream.map(stream, makeLiveBodyDeduper()));
  const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;

  yield* Effect.annotateCurrentSpan({
    "execution.thread_id": input.threadId,
  });
  const eventStreamFrom = (afterSequence: number) =>
    events
      .stream({
        threadId: input.threadId,
        afterSequence,
        bounded: true,
      })
      .pipe(
        Stream.map(threadStreamEventItem),
        coalesceThreadLiveStream,
        Stream.mapError(
          (cause) =>
            new ExecutionGetThreadProjectionError({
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
            new ExecutionGetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed while replaying orchestration V2 thread ${input.threadId}`,
              cause,
            }),
        ),
      );

  const completionMarker = Stream.make({ kind: "synchronized" as const });

  const snapshotThenLive = Effect.fn("ws.execution.threadSnapshotThenLive")(function* () {
    const snapshot = yield* projections
      .getThreadSnapshotWindow(input.threadId, {
        rowLimit: THREAD_HISTORY_SNAPSHOT_ROW_LIMIT,
        deferWork: true,
        userTurnLimit: THREAD_HISTORY_PAGE_POLICY.maxUserTurns,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ExecutionGetThreadProjectionError({
              threadId: input.threadId,
              message: `Failed to load orchestration V2 thread ${input.threadId}`,
              cause,
            }),
        ),
      );
    const { snapshotSequence } = snapshot;
    const snapshotItem = buildBoundedThreadStreamSnapshot({
      ...snapshot,
      compactTurnItems: true,
      dedupeBodies: true,
      compactIds: true,
    });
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
});
