import { describe, expect, it } from "@effect/vitest";
import type { ObservationProjectionStreamItem } from "@exodus/contracts/observation";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  emptyObservationProjectionState,
  followObservationProjection,
  sameObservationRecords,
} from "@exodus/client-runtime/observation";

const cursor = (sequence: number) =>
  ProjectionCursor.make({
    streamId: "obs-stream-1",
    sequence,
  });

describe("observation projection subscription disconnect protection", () => {
  it.live(
    "marks state replaying on stream end and clears replaying once synchronized after reconnect",
    () =>
      Effect.gen(function* () {
        let attempt = 0;
        const states = yield* followObservationProjection(() => {
          attempt += 1;
          if (attempt === 1) {
            return Stream.fromIterable<ObservationProjectionStreamItem>([
              {
                kind: "snapshot",
                snapshot: {
                  cursor: cursor(5),
                  subscriptions: [],
                  cursors: [],
                  coverageIntervals: [],
                  events: [],
                  correlations: [],
                  rules: [],
                  deliveries: [],
                  automationGrants: [],
                  disclosureGrants: [],
                },
              },
            ]);
          }
          return Stream.fromIterable<ObservationProjectionStreamItem>([
            {
              kind: "synchronized",
              cursor: cursor(5),
            },
          ]);
        }).pipe(Stream.take(3), Stream.runCollect);

        const emitted = [...states];
        expect(emitted).toHaveLength(3);
        expect(emitted[0]?.cursor?.sequence).toBe(5);
        expect(emitted[0]?.replaying).toBe(false);
        expect(emitted[1]?.cursor?.sequence).toBe(5);
        expect(emitted[1]?.replaying).toBe(true);
        expect(emitted[2]?.cursor?.sequence).toBe(5);
        expect(emitted[2]?.replaying).toBe(false);
      }),
  );

  it("ignores cursor-only ticks in sameObservationRecords while honoring replaying and scoped fields", () => {
    const base = {
      ...emptyObservationProjectionState,
      cursor: cursor(1),
    };
    const cursorOnly = {
      ...base,
      cursor: cursor(2),
    };
    expect(sameObservationRecords(base, cursorOnly)).toBe(true);
    expect(sameObservationRecords(base, { ...base, replaying: true }, ["rules"])).toBe(false);
    expect(sameObservationRecords(base, { ...base, events: { e1: {} as never } }, ["rules"])).toBe(
      true,
    );
    expect(sameObservationRecords(base, { ...base, events: { e1: {} as never } }, ["events"])).toBe(
      false,
    );
  });
});
