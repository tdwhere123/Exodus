import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as FeatureFlags from "@exodus/shared/FeatureFlags";
import * as SourceControlHost from "@exodus/source-control-core/server/SourceControlHost";
import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import { driver } from "@exodus/source-control-github/server/driver";
import { fakeSourceControlDriverInstance } from "@exodus/source-control-testing/fakeSourceControlDriver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";

import { makeSourceControlDriverLookup } from "../../../src/composition/drivers/sourceControlBuiltInDrivers.ts";

const layer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  FeatureFlags.layerTest(),
  Layer.succeed(SourceControlHost.SourceControlHost, {} as never),
  SourceControlRateLimit.layer,
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected HTTP")),
  ),
);

it.effect("doesn't abandon a shared forge load when the initiating request is cancelled", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const instance = fakeSourceControlDriverInstance(driver.kind);
    let loads = 0;
    const lookup = yield* makeSourceControlDriverLookup(async () => {
      loads++;
      return {
        driver: {
          ...driver,
          make: Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(instance),
          ),
        },
      };
    });

    const first = yield* lookup.get(driver.kind).pipe(Effect.forkScoped);
    yield* Deferred.await(entered);
    const next = yield* lookup.get(driver.kind).pipe(Effect.forkScoped);
    yield* Fiber.interrupt(first);
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(next))?.instance).toBe(instance);
    expect((yield* lookup.get(driver.kind))?.instance).toBe(instance);
    expect(loads).toBe(1);
  }).pipe(Effect.provide(layer)),
);
