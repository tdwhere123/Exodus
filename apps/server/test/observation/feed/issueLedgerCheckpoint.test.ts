import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { ObservationTruthQuery } from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { readIssueLedgerCheckpoint } from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import {
  batch,
  ledger,
  later,
  memoryLedger,
  observedAt,
  seedSubscription,
  subscriptionId,
} from "../truth/observationLedger.testkit.ts";

const read = readIssueLedgerCheckpoint(subscriptionId);

it.effect(
  "does not conflate an unknown subscription or invalid source kind with a first poll",
  () =>
    Effect.gen(function* () {
      assert.equal((yield* read.pipe(Effect.flip))._tag, "subscription_not_found");
      yield* seedSubscription(subscriptionId, "MALFORMED!");
      assert.equal((yield* read.pipe(Effect.flip))._tag, "internal_fault");
      const unknown = ObservationSubscriptionId.make("missing");
      assert.deepEqual(yield* readIssueLedgerCheckpoint(unknown).pipe(Effect.flip), {
        _tag: "subscription_not_found",
        subscriptionId: unknown,
      });
    }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "reopens with the same partial baseline and honors generation and source withdrawal",
  () =>
    Effect.gen(function* () {
      const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const path = (yield* Path.Path).join(dir, "issue.sqlite");
      const live = ledger.pipe(Layer.provideMerge(SqlitePersistence.layerFromPath(path)));
      yield* Effect.gen(function* () {
        yield* seedSubscription();
        assert.deepEqual(yield* read, { baselineEstablished: false, entities: [] });
        yield* (yield* ObservationFactSink).commit(
          {
            ...batch([]),
            baselineSnapshot: {
              baselineId: "partial",
              capturedAt: later,
              replacesPriorBaseline: false,
              entities: [],
            },
          },
          null,
        );
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM exodus_observation_cursors WHERE subscription_id = ${subscriptionId}`;
      }).pipe(Effect.provide(live));
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const query = yield* ObservationTruthQuery;
        const check = (established: boolean) =>
          Effect.gen(function* () {
            const old = yield* query.readTruthSnapshot({ subscriptionId });
            const expected = {
              baselineEstablished:
                old.baseline !== null || old.cursor !== null || old.entities.length > 0,
              entities: old.entities,
            };
            assert.equal(expected.baselineEstablished, established);
            assert.deepEqual(yield* read, expected);
          });
        yield* check(true);
        yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 2 WHERE subscription_id = ${subscriptionId}`;
        yield* check(false);
        yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 1 WHERE subscription_id = ${subscriptionId}`;
        yield* sql`UPDATE exodus_source_refs SET deleted_at = ${later} WHERE source_id IN (SELECT source_id FROM exodus_observation_events WHERE subscription_id = ${subscriptionId} AND is_baseline = 1)`;
        yield* check(false);
      }).pipe(Effect.provide(live));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("skips unrelated malformed history but rejects a malformed current baseline", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    yield* (yield* ObservationFactSink).commit(
      {
        ...batch(["unrelated-history"]),
        baselineSnapshot: {
          baselineId: "current",
          capturedAt: later,
          replacesPriorBaseline: true,
          entities: [{ entityKey: "current", state: { title: "current" }, observedAt }],
        },
      },
      null,
    );
    const sql = yield* SqlClient.SqlClient;
    const query = yield* ObservationTruthQuery;
    const before = yield* read;
    yield* sql`UPDATE exodus_observation_events SET fact_details_json = '{}' WHERE subscription_id = ${subscriptionId} AND is_baseline = 0`;
    assert.equal(
      (yield* query.readTruthSnapshot({ subscriptionId }).pipe(Effect.flip))._tag,
      "internal_fault",
    );
    assert.deepEqual(yield* read, before);
    yield* sql`UPDATE exodus_observation_events SET payload_json = '{}' WHERE subscription_id = ${subscriptionId} AND is_baseline = 1`;
    assert.equal((yield* read.pipe(Effect.flip))._tag, "internal_fault");
  }).pipe(Effect.provide(memoryLedger)),
);
