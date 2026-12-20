import { expect, it } from "@effect/vitest";
import type { OrchestrationV2ThreadStreamItem } from "@exodus/contracts/execution";
import { EventId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { threadProjections } from "../../src/execution/threadStream.ts";
import { v2Now, v2Projection } from "../testkit/orchestrationV2TestFixtures.ts";

it.effect(
  "follows a snapshot through live changes and closes the subscription at the requested result",
  () =>
    Effect.gen(function* () {
      const snapshot: OrchestrationV2ThreadStreamItem = {
        kind: "snapshot",
        snapshotSequence: 4,
        projection: v2Projection,
      };
      const retitle = (sequence: number, title: string): OrchestrationV2ThreadStreamItem => ({
        kind: "event",
        sequence,
        event: {
          id: EventId.make(`event:${sequence}`),
          type: "thread.metadata-updated",
          threadId: v2Projection.thread.id,
          occurredAt: v2Now,
          payload: { ...v2Projection.thread, title },
        },
      });
      let closed = false;
      const frames: OrchestrationV2ThreadStreamItem[] = [
        snapshot,
        { kind: "synchronized" },
        { kind: "unknown-event", sequence: 5, eventType: "future.record" },
        retitle(5, "duplicate"),
        retitle(6, "arrived"),
      ];
      const titles = yield* Stream.fromIterable(frames).pipe(
        Stream.concat(Stream.never),
        Stream.ensuring(
          Effect.sync(() => {
            closed = true;
          }),
        ),
        threadProjections,
        Stream.map((projection) => projection.thread.title),
        Stream.take(2),
        Stream.runCollect,
      );
      expect(titles).toEqual([v2Projection.thread.title, "arrived"]);
      expect(closed).toBe(true);
    }),
);
