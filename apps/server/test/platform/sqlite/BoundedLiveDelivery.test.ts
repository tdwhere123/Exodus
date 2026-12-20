import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { makeBoundedLiveDelivery } from "../../../src/platform/sqlite/BoundedLiveDelivery.ts";

it.effect("replay shares capacity with queued live events and advances past an oversized row", () =>
  Effect.gen(function* () {
    const rows = [1, 2, 3, 4, 5].map((sequence) => ({ sequence }));
    const live = { sequence: 6 };
    const delivery = yield* makeBoundedLiveDelivery({
      maxItems: 4,
      maxSerializedBytes: 3 * Buffer.byteLength(JSON.stringify(live)),
    });
    const queued = yield* delivery.replace([], [live]);
    const page = [...rows.slice(0, 2), { sequence: 3, body: "x".repeat(100) }, ...rows.slice(3)];
    const chunks = yield* delivery
      .deliver(delivery.replayPage(page).pipe(Stream.concat(Stream.fromArray(queued))))
      .pipe(Stream.chunks, Stream.runCollect);
    assert.deepStrictEqual(
      chunks.map((batch) => batch.map((item) => item.sequence)),
      [[1, 2], [3], [4, 5], [6]],
    );
    assert.deepStrictEqual(yield* delivery.usage, { retainedItems: 0, retainedSerializedBytes: 0 });
  }),
);

it.effect("a full live queue leaves one catch-up slot until the reader acknowledges it", () =>
  Effect.gen(function* () {
    const delivery = yield* makeBoundedLiveDelivery({ maxItems: 1 });
    const queued = yield* delivery.replace([], [{ sequence: 3 }]);
    const chunks = yield* delivery
      .deliver(
        delivery
          .replayPage([{ sequence: 1 }, { sequence: 2 }])
          .pipe(Stream.concat(Stream.fromArray(queued))),
      )
      .pipe(Stream.chunks, Stream.runCollect);
    assert.deepStrictEqual(
      chunks.map((batch) => batch.map((item) => item.sequence)),
      [[1], [2], [3]],
    );
  }),
);
