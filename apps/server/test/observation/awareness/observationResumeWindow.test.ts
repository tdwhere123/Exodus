import { expect, it } from "@effect/vitest";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";

import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ObservationQuery from "../../../src/observation/awareness/observationQuery.ts";
import { EVENT_LOG_PRUNED_THROUGH } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  batch,
  memoryLedger,
  observedAt,
  seedSubscription,
  subscriptionId,
} from "../truth/observationLedger.testkit.ts";

const services = ObservationQuery.layer.pipe(Layer.provideMerge(memoryLedger));

it.effect("rejects unusable resume positions without reading the current projection window", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    yield* (yield* ObservationFactSink).commit(batch(["one", "two"]), null);
    const query = yield* ObservationQuery.ObservationQuery;
    const { cursor } = yield* query.snapshot({ subscriptionId });
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_metadata
      (projection_name, schema_version, last_sequence, updated_at)
      VALUES (${EVENT_LOG_PRUNED_THROUGH}, ${ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION}, ${cursor.sequence}, ${observedAt})
      ON CONFLICT(projection_name) DO UPDATE SET last_sequence = excluded.last_sequence`;

    const positions = [
      ["stream_changed", "other-stream", 0],
      ["cursor_expired", cursor.streamId, 0],
      ["gap", cursor.streamId, cursor.sequence + 1],
    ] as const;
    for (const [reason, streamId, sequence] of positions) {
      const queries: string[] = [];
      const record: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          queries.push(statement.compile()[0]);
          return statement;
        });
      const updates = yield* query
        .subscribeStream({
          subscriptionId,
          after: ProjectionCursor.make({ streamId, sequence }),
        })
        .pipe(Stream.runCollect, Effect.provideService(Statement.CurrentTransformer, record));
      expect(updates).toEqual([{ kind: "snapshot_required", reason }]);
      expect(queries.some((s) => /FROM exodus_observation_subscriptions\b/i.test(s))).toBe(false);
    }
    // Equality with both the prune watermark and the head is a valid resume.
    const atHead = query
      .subscribeStream({ subscriptionId, after: cursor })
      .pipe(Stream.take(1), Stream.runCollect);
    expect(yield* atHead).toEqual([{ kind: "synchronized", cursor }]);
    expect(yield* atHead).toEqual([{ kind: "synchronized", cursor }]);
  }).pipe(Effect.provide(services)),
);

it.effect("a valid resume still reports a current projection decoding failure", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    const query = yield* ObservationQuery.ObservationQuery;
    const { cursor } = yield* query.snapshot({ subscriptionId });
    const sql = yield* SqlClient.SqlClient;
    // Valid SQLite JSON but not a schedule accepted by the current subscription codec.
    yield* sql`UPDATE exodus_observation_subscriptions SET schedule_json = '{}' WHERE subscription_id = ${subscriptionId}`;
    const result = yield* query
      .subscribeStream({ subscriptionId, after: cursor })
      .pipe(Stream.take(1), Stream.runCollect, Effect.flip);
    expect(result).toEqual({ _tag: "internal_fault" });
  }).pipe(Effect.provide(services)),
);
