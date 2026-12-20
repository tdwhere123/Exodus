import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import {
  replayAndBufferProjectedLiveEvents,
  type LiveStreamLimits,
  type ReplayLiveInput,
} from "../../../platform/sqlite/BoundedLiveDelivery.ts";
import type { LiveStreamBufferError } from "../../../platform/sqlite/Errors.ts";
import { projectStoredEventForWire } from "../history/WireProjection.ts";
import type * as EventStore from "../../../platform/sqlite/OrchestrationEventStore.ts";

/**
 * Bound each internal subscriber tail and resume from the last delivered durable
 * sequence after overflow without blocking PubSub publishers or dropping events.
 */
function replayAndResyncProjectedLiveEvents<
  A extends { readonly sequence: number },
  B extends { readonly sequence: number },
  E,
  R,
>(
  subscribeFrom: (
    afterSequence: number,
  ) => ReplayLiveInput<A, E, R> & { readonly project: (event: A) => B },
  limits?: LiveStreamLimits,
  afterSequence = 0,
): Stream.Stream<B, E | LiveStreamBufferError, R> {
  return Stream.suspend(() => {
    let cursor = afterSequence;
    const loop = (): Stream.Stream<B, E | LiveStreamBufferError, R> =>
      replayAndBufferProjectedLiveEvents(subscribeFrom(cursor), limits).pipe(
        Stream.tap((event) =>
          Effect.sync(() => {
            cursor = event.sequence;
          }),
        ),
        Stream.catchTag("LiveStreamBufferError", () =>
          Stream.unwrap(
            Effect.logWarning(
              "orchestration live event buffer overflow; resyncing from durable sequence",
              { afterSequence: cursor },
            ).pipe(Effect.as(Stream.suspend(loop))),
          ),
        ),
      );
    return loop();
  });
}

const acquireViewer = (viewers: Map<string, number>, threadId: ThreadId) =>
  Effect.acquireRelease(
    Effect.sync(() => viewers.set(threadId, (viewers.get(threadId) ?? 0) + 1)),
    () =>
      Effect.sync(() => {
        const remaining = viewers.get(threadId)! - 1;
        if (remaining === 0) viewers.delete(threadId);
        else viewers.set(threadId, remaining);
      }),
  );

export const makeEventSinkLive = Effect.fn("EventSink.live")(function* (input: {
  readonly eventStore: EventStore.OrchestrationEventStore["Service"];
}) {
  const viewers = new Map<string, number>();
  const liveEvents = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
  const liveEventsByType = new Map<
    OrchestrationV2DomainEvent["type"],
    PubSub.PubSub<OrchestrationV2StoredEvent>
  >();

  const publishLiveEvents =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2StoredEvent>) {
      yield* PubSub.publishAll(liveEvents, events);
      for (const [type, pubsub] of liveEventsByType) {
        yield* PubSub.publishAll(
          pubsub,
          events.filter((stored) => stored.event.type === type),
        );
      }
    });

  const catchUp = (catchInput: {
    readonly afterSequence: number;
    readonly throughSequence: number;
    readonly threadId?: ThreadId;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
  }): Stream.Stream<OrchestrationV2StoredEvent, unknown> => {
    const pageSize = 256;
    const loop = (afterSequence: number): Stream.Stream<OrchestrationV2StoredEvent, unknown> =>
      Stream.unwrap(
        input.eventStore
          .readAgentEvents({
            afterSequence,
            throughSequence: catchInput.throughSequence,
            ...(catchInput.threadId === undefined ? {} : { threadId: catchInput.threadId }),
            ...(catchInput.eventType === undefined ? {} : { eventType: catchInput.eventType }),
            limit: pageSize,
          })
          .pipe(
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.map((events) => {
              if (events.length === 0) {
                return Stream.empty;
              }
              const current = Stream.fromIterable(events);
              const last = events.at(-1)?.sequence ?? catchInput.throughSequence;
              return events.length < pageSize || last >= catchInput.throughSequence
                ? current
                : Stream.concat(current, loop(last));
            }),
          ),
      );
    return loop(catchInput.afterSequence);
  };

  const stream = (streamInput?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
    readonly bounded?: boolean;
    readonly viewer?: boolean;
  }) => {
    const afterSequence = streamInput?.afterSequence ?? 0;
    const matches = (stored: OrchestrationV2StoredEvent) =>
      (streamInput?.threadId === undefined || stored.event.threadId === streamInput.threadId) &&
      (streamInput?.eventType === undefined || stored.event.type === streamInput.eventType);
    const replay = (fromSequence: number) => (throughSequence: number) =>
      catchUp({
        afterSequence: fromSequence,
        throughSequence,
        ...(streamInput?.threadId === undefined ? {} : { threadId: streamInput.threadId }),
        ...(streamInput?.eventType === undefined ? {} : { eventType: streamInput.eventType }),
      }).pipe(Stream.filter(matches));
    return Stream.unwrap(
      Effect.gen(function* () {
        if (streamInput?.viewer && streamInput.threadId !== undefined) {
          yield* acquireViewer(viewers, streamInput.threadId);
        }
        let pubsub = liveEvents;
        if (streamInput?.eventType !== undefined) {
          const existing = liveEventsByType.get(streamInput.eventType);
          if (existing !== undefined) {
            pubsub = existing;
          } else {
            const created = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
            pubsub = liveEventsByType.get(streamInput.eventType) ?? created;
            liveEventsByType.set(streamInput.eventType, pubsub);
          }
        }
        const live = (fromSequence: number, project: typeof projectStoredEventForWire) => ({
          subscribe: PubSub.subscribe(pubsub),
          latestSequence: input.eventStore.latestAgentSequence(),
          afterSequence: fromSequence,
          filter: matches,
          replay: replay(fromSequence),
          project,
        });
        return streamInput?.bounded === true
          ? replayAndBufferProjectedLiveEvents(live(afterSequence, projectStoredEventForWire))
          : replayAndResyncProjectedLiveEvents(
              (fromSequence) => live(fromSequence, (stored) => stored),
              undefined,
              afterSequence,
            );
      }),
    );
  };

  return { publishLiveEvents, stream, isViewed: (threadId: string) => viewers.has(threadId) };
});
