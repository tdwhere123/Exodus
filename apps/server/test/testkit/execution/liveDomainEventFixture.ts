import type { OrchestrationV2DomainEvent } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  EventSinkV2,
  liveDomainEvents,
  type EventSinkV2Error,
} from "../../../src/execution/engine/commit/EventSink.ts";

/** Supply an already-committed tail to reactor tests; SQLite contracts are covered by EventSink tests. */
export const layerLiveDomainEventFixture = (
  events: Stream.Stream<OrchestrationV2DomainEvent, EventSinkV2Error>,
) =>
  Layer.mock(EventSinkV2)({
    latestSequence: () => Effect.succeed(0),
    stream: () =>
      events.pipe(
        Stream.mapAccum(
          () => 0,
          (sequence, event) => [sequence + 1, [{ sequence: sequence + 1, commandId: null, event }]],
        ),
      ),
  });

/** Real journal tail kept lazy inside forked fixture subscriptions. */
export const liveCommittedEvents = Stream.unwrap(Effect.map(EventSinkV2, liveDomainEvents));
