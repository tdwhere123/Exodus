import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { type EventSinkV2, liveDomainEvents } from "../../commit/EventSink.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  OrchestratorDomainEventStreamError,
  OrchestratorProjectionError,
  type OrchestratorV2Error,
} from "./errors.ts";

export interface OrchestratorV2ReadShape {
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, OrchestratorV2Error>;
  readonly streamDomainEvents: Stream.Stream<OrchestrationV2DomainEvent, OrchestratorV2Error>;
}

export function makeOrchestratorReadFacade({
  projectionStore,
  eventSink,
}: {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly eventSink: EventSinkV2["Service"];
}): OrchestratorV2ReadShape {
  return {
    getThreadProjection: Effect.fn("OrchestratorV2.getThreadProjection")(function (threadId) {
      return projectionStore
        .getThreadProjection(threadId)
        .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));
    }),
    streamDomainEvents: liveDomainEvents(eventSink).pipe(
      Stream.mapError(
        (cause) =>
          new OrchestratorDomainEventStreamError({
            cause,
          }),
      ),
    ),
  };
}
