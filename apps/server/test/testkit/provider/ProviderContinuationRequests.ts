import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import {
  ProviderContinuationRequests as DurableRequests,
  type ProviderContinuationRequest,
} from "@exodus/provider-core/server/ProviderContinuationRequests";
export type { ProviderContinuationRequest };

export class ProviderContinuationRequests extends Context.Service<
  ProviderContinuationRequests,
  {
    readonly offer: (request: ProviderContinuationRequest) => Effect.Effect<void>;
    readonly take: Effect.Effect<ProviderContinuationRequest>;
  }
>()("@exodus/server/test/testkit/provider/ProviderContinuationRequests") {}

const observed = Layer.effect(
  ProviderContinuationRequests,
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<ProviderContinuationRequest>();
    return {
      offer: (request: ProviderContinuationRequest) =>
        Queue.offer(queue, request).pipe(Effect.asVoid),
      take: Queue.take(queue),
    };
  }),
);
export const layer = Layer.effect(DurableRequests, ProviderContinuationRequests).pipe(
  Layer.provideMerge(observed),
);
