import { ThreadId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "@effect/vitest";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import { makeForgeCapabilityCache } from "../../../../src/transport/mcp/transport/httpAuth.ts";

it.effect("retries a failed forge lookup and caches confirmed absence", () =>
  Effect.gen(function* () {
    let reads = 0;
    const cache = yield* makeForgeCapabilityCache(() =>
      Effect.suspend(() => (++reads === 1 ? Effect.fail("lookup failed") : Effect.succeed(false))),
    );
    const get = Cache.get(cache, ThreadId.make("thread-test"));
    expect(yield* Effect.flip(get)).toBe("lookup failed");
    expect(yield* get).toBe(false);
    expect(yield* get).toBe(false);
    expect(reads).toBe(2);
  }),
);
