import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as LiveStreamBudget from "../../../platform/sqlite/LiveStreamBudget.ts";
import { projectStoredEventForWire } from "../history/WireProjection.ts";
import type * as EventStore from "../journal/EventStore.ts";

export const makeEventSinkLive = (input: {
  readonly eventStore: EventStore.EventStoreV2["Service"];
  readonly liveEvents: PubSub.PubSub<OrchestrationV2StoredEvent>;
  readonly liveEventsByType: Map<
    OrchestrationV2DomainEvent["type"],
    PubSub.PubSub<OrchestrationV2StoredEvent>
  >;
}) => {
  const publishLiveEvents =
    /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
    Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2StoredEvent>) {
      yield* PubSub.publishAll(input.liveEvents, events);
      for (const [type, pubsub] of input.liveEventsByType) {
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
          .read({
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
        let pubsub = input.liveEvents;
        if (streamInput?.eventType !== undefined) {
          const existing = input.liveEventsByType.get(streamInput.eventType);
          if (existing !== undefined) {
            pubsub = existing;
          } else {
            const created = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
            pubsub = input.liveEventsByType.get(streamInput.eventType) ?? created;
            input.liveEventsByType.set(streamInput.eventType, pubsub);
          }
        }
        const live = (fromSequence: number, project: typeof projectStoredEventForWire) => ({
          subscribe: PubSub.subscribe(pubsub),
          latestSequence: input.eventStore.latestSequence(),
          afterSequence: fromSequence,
          filter: matches,
          replay: replay(fromSequence),
          project,
        });
        return streamInput?.bounded === true
          ? LiveStreamBudget.replayAndBufferProjectedLiveEvents(
              live(afterSequence, projectStoredEventForWire),
            )
          : LiveStreamBudget.replayAndResyncProjectedLiveEvents(
              (fromSequence) => live(fromSequence, (stored) => stored),
              undefined,
              afterSequence,
            );
      }),
    );
  };

  return { publishLiveEvents, stream };
};
