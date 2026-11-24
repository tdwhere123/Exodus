import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as NativeChildWorkQuery from "./NativeChildWorkQuery.ts";

it.effect("returns no native children for Pi-only runtime", () =>
  Effect.gen(function* () {
    const query = yield* NativeChildWorkQuery.NativeChildWorkQuery;
    const result = yield* query.getNativeChildWork({
      threadId: ThreadId.make("thread-child"),
    });
    expect(result).toEqual({ children: [] });
  }).pipe(Effect.provide(NativeChildWorkQuery.layer)),
);
