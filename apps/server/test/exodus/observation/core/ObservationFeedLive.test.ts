import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PositiveInt } from "@exodus/contracts";
import { BotId, ObservationSubscriptionId } from "@exodus/contracts/exodus";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../../../../src/persistence/Sqlite.ts";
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
} from "./observationLedger.testkit.ts";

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
    const gap = yield* sink.commit({
      ...batch([], 2),
      historyGap: { reason: "Disconnected", gapFromAt: observedAt, gapThroughAt: later, detectedAt: later },
    }, first.cursor.version);
    yield* sink.commit(batch(["after"], 3), gap.cursor.version);
    const page = yield* feed.readAfter(automation, null, PositiveInt.make(20));
    assert.deepEqual(page.changes.map((change) =>
      change._tag === "fact" ? change.fact.dedupeKey : change.gap.reason,
    ), ["before", "Disconnected", "after"]);
    assert.deepEqual(page.changes.map(({ sequence }) => sequence), [1, 3, 4]);
    const resumed = yield* feed.readAfter(automation, page.changes[1]!.cursor, PositiveInt.make(20));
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
