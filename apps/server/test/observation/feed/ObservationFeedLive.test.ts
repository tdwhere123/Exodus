import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PositiveInt, BotId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import {
  ObservationChangeFeed,
  ObservationTruthQuery,
  ObservationSourceCheckpoint,
} from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as NodeSqlite from "node:sqlite";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import * as Catalog from "../../../src/source/catalog/FormalSourceCatalog.ts";
import { tombstoneFormalSource } from "../../../src/source/reader/sourceStore.ts";
import { readObservationSourceDelta } from "../../../src/observation/feed/ObservationFeedLive.ts";

import { readObservationLedgerBaselineState } from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import {
  batch,
  externalKind,
  later,
  ledger,
  memoryLedger,
  observedAt,
  readCounts,
  seedSubscription,
  subscriptionId,
} from "../truth/observationLedger.testkit.ts";

const restoreCheckpoint = Schema.decodeUnknownSync(
  Schema.fromJsonString(ObservationSourceCheckpoint),
);
const automation = { consumer: "automation", consumerId: "scheduler", subscriptionId } as const;
const alaya = { consumer: "alaya", consumerId: "memory", sourceKind: externalKind } as const;
const limit = PositiveInt.make(2);

it.effect("reads snapshot state, immutable fact details, and coverage without consuming them", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    const sink = yield* ObservationFactSink;
    const query = yield* ObservationTruthQuery;
    const initial = batch(["newer", "older"]);
    const correlation = {
      targetKind: "issue",
      targetId: "issue-1",
      authorizing: false,
      hintReason: "Related issue",
    } as const;
    const receipt = yield* sink.commit(
      {
        ...initial,
        facts: initial.facts.map((fact, index) => ({
          ...fact,
          entityKey: "article",
          stateSnapshot: index === 0 ? null : { earlier: true },
          occurredAt: index === 0 ? later : observedAt,
          correlationHints: [correlation],
        })),
      },
      null,
    );
    const counts = yield* readCounts;
    const truth = yield* query.readTruthSnapshot({ subscriptionId });
    assert.deepEqual(truth.cursor, receipt.cursor);
    assert.deepEqual(
      truth.entities.map(({ state, sourceRef }) => ({ state, sourceRef })),
      [{ state: null, sourceRef: receipt.recordedFacts[0]!.sourceRef }],
    );
    assert.deepEqual(yield* query.readCoverage(subscriptionId), truth.coverage);
    const first = yield* query.listFacts({ subscriptionId, limit: PositiveInt.make(1) });
    assert.isTrue(first.hasMore);
    assert.deepEqual(first.facts[0]?.correlationHints, [correlation]);
    assert.equal(first.facts[0]?.stateSnapshot, null);
    const second = yield* query.listFacts({ subscriptionId, limit, afterCursor: first.nextCursor });
    assert.deepEqual(
      second.facts.map(({ dedupeKey }) => dedupeKey),
      ["older"],
    );
    assert.isFalse(second.hasMore);
    assert.deepEqual(yield* readCounts, counts);
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "resumes independent consumer cursors after reopening SQLite and delivers coverage-only changes",
  () =>
    Effect.gen(function* () {
      const temp = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const path = (yield* Path.Path).join(temp, "ledger.sqlite");
      const live = ledger.pipe(Layer.provideMerge(SqlitePersistence.layerFromPath(path)));
      const initial = yield* Effect.gen(function* () {
        yield* seedSubscription();
        const sink = yield* ObservationFactSink;
        const feed = yield* ObservationChangeFeed;
        const receipt = yield* sink.commit(batch(["a", "b", "c"]), null);
        const first = yield* feed.readAfter(automation, null, limit);
        const other = yield* feed.readAfter(alaya, null, PositiveInt.make(1));
        assert.deepEqual(
          first.facts.map(({ dedupeKey }) => dedupeKey),
          ["a", "b"],
        );
        assert.isTrue(first.hasMore);
        assert.deepEqual(
          other.facts.map(({ dedupeKey }) => dedupeKey),
          ["a"],
        );
        return { first, other, version: receipt.cursor.version };
      }).pipe(Effect.provide(live));

      yield* Effect.gen(function* () {
        const feed = yield* ObservationChangeFeed;
        const sink = yield* ObservationFactSink;
        const second = yield* feed.readAfter(automation, initial.first.nextCursor, limit);
        assert.deepEqual(
          second.facts.map(({ dedupeKey }) => dedupeKey),
          ["c"],
        );
        assert.lengthOf(second.coverage.intervals, 1);
        assert.isFalse(second.hasMore);
        const other = yield* feed.readAfter(alaya, initial.other.nextCursor, limit);
        assert.deepEqual(
          other.facts.map(({ dedupeKey }) => dedupeKey),
          ["b", "c"],
        );
        assert.equal(
          (yield* Effect.flip(feed.readAfter(alaya, second.nextCursor, limit)))._tag,
          "invalid_cursor",
        );
        const historyGap = {
          reason: "Disconnected",
          detectedAt: later,
          gapFromAt: observedAt,
          gapThroughAt: later,
        };
        yield* sink.commit({ ...batch([], 2), historyGap }, initial.version);
        const counts = yield* readCounts;
        const gapPage = yield* feed.readAfter(automation, second.nextCursor, limit);
        assert.deepEqual(gapPage.facts, []);
        assert.deepEqual(gapPage.coverage.gaps, [historyGap]);
        assert.notDeepEqual(gapPage.nextCursor, second.nextCursor);
        const streamed = yield* feed
          .subscribe(alaya, other.nextCursor)
          .pipe(Stream.take(1), Stream.runCollect);
        assert.equal(streamed[0]?._tag, "facts");
        if (streamed[0]?._tag === "facts")
          assert.deepEqual(streamed[0].page.coverage.gaps, [historyGap]);
        assert.deepEqual(yield* readCounts, counts);
      }).pipe(Effect.provide(live));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps scoped consumer cursors from skipping another subscription's facts", () =>
  Effect.gen(function* () {
    const otherId = ObservationSubscriptionId.make("other");
    yield* seedSubscription();
    yield* seedSubscription(otherId);
    const sink = yield* ObservationFactSink;
    const feed = yield* ObservationChangeFeed;
    yield* sink.commit(batch(["a"]), null);
    yield* sink.commit(
      batch(["b"], 1, { subscriptionId: otherId, sourceKind: externalKind }),
      null,
    );
    const first = yield* feed.readAfter(automation, null, limit);
    const privatePage = yield* feed.readAfter(
      { ...automation, botId: BotId.make("unrelated-bot") },
      null,
      limit,
    );
    assert.deepEqual(privatePage.facts, []);
    assert.deepEqual(privatePage.coverage.intervals, []);
    const result = yield* Effect.flip(
      feed.readAfter({ ...automation, subscriptionId: otherId }, first.nextCursor, limit),
    );
    assert.deepEqual(result, { _tag: "invalid_cursor", reason: "consumer_mismatch" });
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect("returns facts and gaps in commit order with individually resumable cursors", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    const sink = yield* ObservationFactSink;
    const feed = yield* ObservationChangeFeed;
    const first = yield* sink.commit(batch(["before"]), null);
    const gap = yield* sink.commit(
      {
        ...batch([], 2),
        historyGap: {
          reason: "Disconnected",
          gapFromAt: observedAt,
          gapThroughAt: later,
          detectedAt: later,
        },
      },
      first.cursor.version,
    );
    yield* sink.commit(batch(["after"], 3), gap.cursor.version);
    const page = yield* feed.readAfter(automation, null, PositiveInt.make(20));
    assert.deepEqual(
      page.changes.map((change) =>
        change._tag === "fact" ? change.fact.dedupeKey : change.gap.reason,
      ),
      ["before", "Disconnected", "after"],
    );
    assert.deepEqual(
      page.changes.map(({ sequence }) => sequence),
      [1, 3, 4],
    );
    const resumed = yield* feed.readAfter(
      automation,
      page.changes[1]!.cursor,
      PositiveInt.make(20),
    );
    assert.deepEqual(resumed.changes, page.changes.slice(2));
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect("streams new facts after a subscriber catches up to the durable head", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    const sink = yield* ObservationFactSink;
    const feed = yield* ObservationChangeFeed;
    const first = yield* sink.commit(batch(["a"]), null);
    const head = yield* feed.readAfter(automation, null, limit);
    const tail = yield* Effect.forkScoped(
      feed.subscribe(automation, head.nextCursor).pipe(Stream.take(1), Stream.runCollect),
    );
    yield* Effect.yieldNow;
    yield* sink.commit(batch(["b"], 2), first.cursor.version);
    const events = yield* Fiber.join(tail);
    const event = events[0];
    assert.equal(event?._tag, "facts");
    if (event?._tag === "facts") {
      assert.deepEqual(
        event.page.facts.map(({ dedupeKey }) => dedupeKey),
        ["b"],
      );
    }
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "distinguishes empty, partial, legacy and complete baselines in the current generation",
  () =>
    Effect.gen(function* () {
      yield* seedSubscription();
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* ObservationFactSink;
      const read = readObservationLedgerBaselineState(subscriptionId);
      assert.deepEqual(yield* read, { cursor: null, hasCompleteBaseline: false, entities: [] });
      const gapOnly = yield* sink.commit(
        {
          ...batch([]),
          historyGap: {
            reason: "incomplete capture",
            gapFromAt: observedAt,
            gapThroughAt: later,
            detectedAt: later,
          },
        },
        null,
      );
      assert.deepEqual(yield* read, {
        cursor: gapOnly.cursor,
        hasCompleteBaseline: false,
        entities: [],
      });
      const partial = yield* sink.commit(
        {
          ...batch([], 2),
          baselineSnapshot: {
            baselineId: "partial",
            capturedAt: later,
            replacesPriorBaseline: false,
            entities: [],
          },
        },
        gapOnly.cursor.version,
      );
      assert.isFalse((yield* read).hasCompleteBaseline);
      const empty = yield* sink.commit(
        {
          ...batch([], 3),
          baselineSnapshot: {
            baselineId: "complete",
            capturedAt: later,
            replacesPriorBaseline: true,
            entities: [],
          },
        },
        partial.cursor.version,
      );
      assert.deepEqual(yield* read, {
        cursor: empty.cursor,
        hasCompleteBaseline: true,
        entities: [],
      });
      yield* sink.commit(
        {
          ...batch([], 4),
          baselineSnapshot: {
            baselineId: "newer-partial",
            capturedAt: later,
            replacesPriorBaseline: false,
            entities: [],
          },
        },
        empty.cursor.version,
      );
      assert.isTrue((yield* read).hasCompleteBaseline);
      yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 2 WHERE subscription_id = ${subscriptionId}`;
      assert.isFalse((yield* read).hasCompleteBaseline);
    }).pipe(Effect.provide(memoryLedger)),
);

it.effect("keeps the cursor, visible complete marker and entities in one read transaction", () =>
  Effect.gen(function* () {
    const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const path = (yield* Path.Path).join(dir, "environment-baseline.sqlite");
    yield* Effect.gen(function* () {
      yield* seedSubscription();
      const sink = yield* ObservationFactSink;
      const receipt = yield* sink.commit(
        {
          ...batch([]),
          baselineSnapshot: {
            baselineId: "before",
            capturedAt: later,
            replacesPriorBaseline: true,
            entities: [{ entityKey: "tracked", observedAt, state: { value: 1 } }],
          },
        },
        null,
      );
      let mutated = false;
      const writer = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(path)),
        (db) => Effect.sync(() => db.close()),
      );
      const probe: Statement.Transformer = (statement) =>
        Effect.sync(() => {
          const [query] = statement.compile();
          if (!mutated && query.includes("SELECT 1 AS present")) {
            const plan = writer.prepare("EXPLAIN QUERY PLAN " + query).all(subscriptionId);
            assert.isTrue(
              plan.some((row) =>
                String(row.detail).includes("exodus_observation_baselines_generation_idx"),
              ),
            );
            writer
              .prepare(
                "UPDATE exodus_source_refs SET deleted_at = ? WHERE source_id IN (SELECT source_id FROM exodus_observation_events WHERE subscription_id = ? AND is_baseline = 1)",
              )
              .run(later, subscriptionId);
            mutated = true;
          }
          return statement;
        });
      const before = yield* readObservationLedgerBaselineState(subscriptionId).pipe(
        Effect.provideService(Statement.CurrentTransformer, probe),
      );
      assert.isTrue(mutated);
      assert.deepEqual(before.cursor, receipt.cursor);
      assert.isTrue(before.hasCompleteBaseline);
      assert.deepEqual(
        before.entities.map((e) => e.entityKey),
        ["tracked"],
      );
      const after = yield* readObservationLedgerBaselineState(subscriptionId);
      assert.deepEqual(after, { cursor: receipt.cursor, hasCompleteBaseline: false, entities: [] });
    }).pipe(Effect.provide(ledger.pipe(Layer.provideMerge(SqlitePersistence.layerFromPath(path)))));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "withdraws a previously consumed fact on a quiet feed and resumes both scoped cursors",
  () =>
    Effect.gen(function* () {
      const sink = yield* ObservationFactSink;
      const scope = { ...alaya, subscriptionId };
      const one = PositiveInt.make(1);
      yield* seedSubscription();
      const other = ObservationSubscriptionId.make("other");
      yield* seedSubscription(other);
      const initial = yield* sink.commit(batch(["old"]), null);
      const first = yield* readObservationSourceDelta(scope, null, limit);
      assert.isFalse(first.hasMore);
      const stored = new Set(
        first.changes.flatMap((change) =>
          change._tag === "fact" ? [change.fact.sourceRef.sourceId] : [],
        ),
      );
      assert.equal(stored.size, 1);
      const unrelated = yield* sink.commit(
        batch(["unrelated"], 1, { subscriptionId: other, sourceKind: externalKind }),
        null,
      );
      for (const receipt of [unrelated, initial]) {
        yield* tombstoneFormalSource({ ...receipt.recordedFacts[0]!.sourceRef, deletedAt: later });
      }
      const middle = yield* readObservationSourceDelta(
        scope,
        restoreCheckpoint(JSON.stringify(first.checkpoint)),
        one,
      );
      assert.isEmpty(middle.withdrawals);
      assert.isTrue(middle.hasMore);
      const last = yield* readObservationSourceDelta(scope, middle.checkpoint, one);
      assert.isEmpty(last.changes);
      assert.deepEqual(last.checkpoint.feed, first.checkpoint.feed);
      assert.deepEqual(last.withdrawals, [
        { ...initial.recordedFacts[0]!.sourceRef, deletedAt: later },
      ]);
      for (const deletion of last.withdrawals) stored.delete(deletion.sourceId);
      assert.equal(stored.size, 0);
      const idle = yield* readObservationSourceDelta(scope, last.checkpoint, one);
      assert.isEmpty(idle.withdrawals);
      assert.deepEqual(idle.checkpoint, last.checkpoint);
      assert.equal(
        (yield* Effect.flip(
          readObservationSourceDelta({ ...scope, subscriptionId: other }, last.checkpoint, one),
        ))._tag,
        "invalid_cursor",
      );
    }).pipe(Effect.provide(Catalog.layer.pipe(Layer.provideMerge(memoryLedger)))),
);
