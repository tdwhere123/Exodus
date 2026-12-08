import { assert, it } from "@effect/vitest";
import { EntityVersion, Revision } from "@exodus/contracts/protocol/identity";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { batch, memoryLedger, observedAt, seedSubscription, subscriptionId } from "../truth/observationLedger.testkit.ts";

it.effect("persists correlation hints in the commit transaction without an authorizing flag", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* ObservationFactSink;
    yield* seedSubscription();
    const input = batch(["linked"]);
    const first = input.facts[0];
    if (first === undefined) return yield* Effect.die("missing fact");
    const committed = yield* sink.commit(
      {
        ...input,
        facts: [
          {
            ...first,
            correlationHints: [{ targetKind: "room", targetId: "room-1", authorizing: false }],
          },
        ],
      },
      null,
    );
    const rows = yield* sql<{ targetKind: string; targetId: string }>`
      SELECT target_kind AS targetKind, target_id AS targetId
      FROM exodus_observation_correlations
      WHERE event_id = ${committed.recordedFacts[0]!.eventId}
    `;
    assert.deepEqual(rows, [{ targetKind: "room", targetId: "room-1" }]);
    const [stored] = yield* sql<{ details: string }>`
      SELECT fact_details_json AS details FROM exodus_observation_events
      WHERE event_id = ${committed.recordedFacts[0]!.eventId}
    `;
    assert.equal(stored?.details.includes('"authorizing":false'), true);
    const replay = yield* sink.commit(
      {
        ...input,
        nextCursor: { ...input.nextCursor, version: EntityVersion.make(2) },
        coverageInterval: { ...input.coverageInterval, cursorVersion: Revision.make(2) },
        facts: [
          {
            ...first,
            correlationHints: [{ targetKind: "room", targetId: "room-1", authorizing: false }],
          },
        ],
      },
      committed.cursor.version,
    );
    assert.equal(replay.duplicateCount, 1);
    const [count] = yield* sql<{ count: number }>`
      SELECT count(*) AS count FROM exodus_observation_correlations
    `;
    assert.equal(count?.count, 1);
    assert.equal(observedAt.length > 0, true);
  }).pipe(Effect.provide(memoryLedger)),
);
