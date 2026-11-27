import { assert, it } from "@effect/vitest";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@exodus/provider-core/server/ProviderContinuationRequests";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layer } from "../../../../src/execution/provider/registry/ProviderOrchestrationAdapterInfrastructure.ts";

const WorkerQueue =
  Context.Service<
    Context.Service.Shape<typeof ProviderContinuationRequests.ProviderContinuationRequests>
  >("WorkerContinuationQueue");
const worker = Layer.effect(
  WorkerQueue,
  ProviderContinuationRequests.ProviderContinuationRequests,
).pipe(Layer.provide(ProviderContinuationRequests.layer));

it.effect(
  "provides thread IDs and shares the worker's continuation queue without persistence",
  () =>
    Effect.gen(function* () {
      const ids = yield* IdAllocator.IdAllocatorV2;
      assert.notEqual(yield* ids.allocate.thread({}), yield* ids.allocate.thread({}));
      assert.strictEqual(
        yield* ProviderContinuationRequests.ProviderContinuationRequests,
        yield* WorkerQueue,
      );
    }).pipe(Effect.provide(Layer.merge(layer, worker))),
);
