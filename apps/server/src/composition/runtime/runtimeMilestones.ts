import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as EventSink from "../../execution/commit/EventSink.ts";
import * as ProjectionStore from "../../execution/projection/ProjectionStore.ts";
import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import { makeThreadMilestonePublisher } from "../../workflow/observation/threadMilestones.ts";

export const layerThreadMilestones = Layer.effectDiscard(
  Effect.gen(function* () {
    const events = EventSink.liveDomainEvents(yield* EventSink.EventSinkV2);
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const publish = yield* makeThreadMilestonePublisher(projections.getThread);
    yield* Stream.runForEach(events, publish).pipe(
      Effect.catchCause((cause) => Effect.logWarning("milestone stream failed", { cause })),
      forkParked,
    );
  }),
).pipe(Layer.provide(ProjectionStore.layer));
