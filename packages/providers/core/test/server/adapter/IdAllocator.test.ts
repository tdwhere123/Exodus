import { assert, it } from "@effect/vitest";
import * as IdAllocator from "../../../src/server/adapter/IdAllocator.ts";
import * as Effect from "effect/Effect";

it.effect("provides distinct thread IDs", () =>
  Effect.gen(function* () {
    const ids = yield* IdAllocator.IdAllocatorV2;
    assert.notEqual(yield* ids.allocate.thread({}), yield* ids.allocate.thread({}));
  }).pipe(Effect.provide(IdAllocator.layer)),
);
