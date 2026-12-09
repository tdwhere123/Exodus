import { assert, it } from "@effect/vitest";
import {
  PositiveInt,
  EntityVersion,
  ObservationEventId,
  ObservationSubscriptionId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant } from "@exodus/contracts/observation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ObservationFactBatch } from "../src/collector.ts";
import {
  ObservationChangeFeed,
  ObservationChangeFeedEvent,
  ObservationConsumerScope,
  ObservationFactRecord,
  ObservationFeedCursor,
  ObservationFeedError,
  ObservationFeedPage,
  ObservationTruthQuery,
  ObservationTruthSnapshot,
} from "../src/feed.ts";
import {
  ObservationCommitReceipt,
  ObservationCommitRequest,
  ObservationFactSink,
  ObservationSinkError,
} from "../src/sink.ts";
import { ObservationSourceKind } from "../src/source.ts";

const T0 = ObservationInstant.make("2026-11-26T00:00:00.000Z");
const T1 = ObservationInstant.make("2026-11-26T00:10:00.000Z");
const T2 = ObservationInstant.make("2026-11-26T00:20:00.000Z");

const decodeReceipt = Schema.decodeUnknownSync(ObservationCommitReceipt, {
  onExcessProperty: "error",
});
const decodeCommitRequest = Schema.decodeUnknownSync(ObservationCommitRequest, {
  onExcessProperty: "error",
});
const decodeSinkError = Schema.decodeUnknownSync(ObservationSinkError, {
  onExcessProperty: "error",
});
const decodeFeedCursor = Schema.decodeUnknownSync(ObservationFeedCursor, {
  onExcessProperty: "error",
});
const decodeFactRecord = Schema.decodeUnknownSync(ObservationFactRecord, {
  onExcessProperty: "error",
});
const decodeTruthSnapshot = Schema.decodeUnknownSync(ObservationTruthSnapshot, {
  onExcessProperty: "error",
});
const decodeFeedPage = Schema.decodeUnknownSync(ObservationFeedPage, {
  onExcessProperty: "error",
});
const decodeFeedError = Schema.decodeUnknownSync(ObservationFeedError, {
  onExcessProperty: "error",
});
const decodeFeedEvent = Schema.decodeUnknownSync(ObservationChangeFeedEvent, {
  onExcessProperty: "error",
});
const decodeConsumerScope = Schema.decodeUnknownSync(ObservationConsumerScope, {
  onExcessProperty: "error",
});
const decodeBatch = Schema.decodeUnknownSync(ObservationFactBatch, {
  onExcessProperty: "error",
});

const sampleFactRecord = {
  eventId: "ev-1",
  subscriptionId: "sub-1",
  sourceKind: "vendor.retired-connector",
  trustTier: "external_untrusted",
  dedupeKey: "item-1",
  sourceRef: { sourceId: "src-1", revision: 1 },
  audience: { kind: "user_private" },
  occurredAt: T0,
  receivedAt: T1,
  relayReceivedAt: null,
  summary: "Vendor connector recorded item 1",
  payload: { id: 1 },
  correlationHints: [{ targetKind: "conversation", targetId: "conv-1", authorizing: false }],
  createdAt: T1,
} as const;

it("decodes sink receipts, commit requests, and all sink error tags while rejecting excess properties", () => {
  const receipt = decodeReceipt({
    subscriptionId: "sub-1",
    sourceKind: "builtin.webhook",
    cursor: {
      subscriptionId: "sub-1",
      cursorToken: "c1",
      coverageMode: "push_stream",
      coveredFromAt: T0,
      coveredThroughAt: T1,
      historyGap: null,
      syncedAt: T1,
      version: 1,
    },
    recordedCount: 1,
    duplicateCount: 1,
    recordedFacts: [
      {
        dedupeKey: "k-1",
        eventId: "ev-1",
        sourceRef: { sourceId: "src-1", revision: 1 },
        status: "recorded",
      },
      {
        dedupeKey: "k-2",
        eventId: "ev-2",
        sourceRef: { sourceId: "src-2", revision: 1 },
        status: "duplicate",
      },
    ],
    committedAt: T1,
    baselineUpdated: false,
  });
  assert.strictEqual(receipt.recordedCount, 1);
  assert.strictEqual(receipt.duplicateCount, 1);

  assert.throws(() =>
    decodeReceipt({
      ...receipt,
      recordedCount: 2,
    }),
  );
  assert.throws(() =>
    decodeReceipt({
      ...receipt,
      sqliteLastInsertRowId: 42,
    }),
  );

  const commitRequest = decodeCommitRequest({
    expectedCursorVersion: null,
    batch: {
      subscriptionId: "sub-1",
      sourceKind: "builtin.webhook",
      facts: [
        {
          dedupeKey: "k-1",
          occurredAt: T0,
          summary: "Webhook delivery",
          payload: { ok: true },
        },
      ],
      nextCursor: receipt.cursor,
      coverageInterval: {
        subscriptionId: "sub-1",
        cursorVersion: 1,
        intervalOrdinal: 0,
        coverageMode: "push_stream",
        coveredFromAt: T0,
        coveredThroughAt: T1,
        historyGap: null,
        recordedAt: T1,
      },
    },
  });
  assert.isNull(commitRequest.expectedCursorVersion);

  const sinkErrors = [
    {
      _tag: "cursor_version_conflict",
      subscriptionId: "sub-1",
      expectedCursorVersion: 1,
      actualCursorVersion: 2,
    },
    {
      _tag: "subscription_inactive",
      subscriptionId: "sub-1",
      status: "paused",
    },
    {
      _tag: "subscription_not_found",
      subscriptionId: "sub-1",
    },
    {
      _tag: "unsupported_source_kind",
      subscriptionId: "sub-1",
      sourceKind: "vendor.missing",
    },
    {
      _tag: "internal_fault",
    },
  ] as const;

  for (const err of sinkErrors) {
    assert.strictEqual(decodeSinkError(err)._tag, err._tag);
  }
  assert.throws(() =>
    decodeSinkError({
      _tag: "internal_fault",
      sqlStatement: "SELECT 1",
    }),
  );
});

it("decodes independent consumer feed cursors, readable unknown-kind records, snapshots, and pages", () => {
  for (const consumer of ["automation", "workflow", "awareness", "alaya"] as const) {
    const cursor = decodeFeedCursor({ consumer, token: `seq-${consumer}-10` });
    assert.strictEqual(cursor.consumer, consumer);
  }
  assert.throws(() => decodeFeedCursor({ consumer: "unknown", token: "seq-1" }));
  assert.throws(() => decodeFeedCursor({ consumer: "alaya", token: "seq-1", extraOffset: 5 }));

  const record = decodeFactRecord(sampleFactRecord);
  assert.strictEqual(record.sourceKind, "vendor.retired-connector");
  assert.strictEqual(record.correlationHints[0]?.authorizing, false);

  assert.throws(() =>
    decodeFactRecord({
      ...sampleFactRecord,
      correlationHints: [{ targetKind: "project", targetId: "proj-1", authorizing: true }],
    }),
  );
  assert.throws(() =>
    decodeFactRecord({
      ...sampleFactRecord,
      sourceRef: { sourceId: "src-1", revision: 1, rawSqlId: 9 },
    }),
  );

  const gap = {
    reason: "History expired before catchup",
    gapFromAt: T0,
    gapThroughAt: T1,
    detectedAt: T2,
  } as const;

  const snapshot = decodeTruthSnapshot({
    subscriptionId: "sub-1",
    sourceKind: "vendor.retired-connector",
    trustTier: "external_untrusted",
    cursor: {
      subscriptionId: "sub-1",
      cursorToken: "tok-1",
      coverageMode: "latest_snapshot",
      coveredFromAt: T1,
      coveredThroughAt: T2,
      historyGap: gap,
      syncedAt: T2,
      version: 2,
    },
    coverage: {
      cursor: null,
      intervals: [],
      hasHistoryGap: true,
      latestGap: gap,
    },
    baseline: null,
    entities: [],
    recentFacts: [record],
    capturedAt: T2,
  });
  assert.strictEqual(snapshot.recentFacts.length, 1);

  assert.throws(() =>
    decodeTruthSnapshot({
      ...snapshot,
      coverage: {
        cursor: null,
        intervals: [],
        hasHistoryGap: true,
        latestGap: null,
      },
    }),
  );

  const page = decodeFeedPage({
    changes: [
      { _tag: "fact", sequence: 1, cursor: { consumer: "alaya", token: "seq-1" }, fact: record },
      {
        _tag: "gap",
        sequence: 2,
        cursor: { consumer: "alaya", token: "seq-2" },
        subscriptionId: record.subscriptionId,
        gap,
      },
    ],
    facts: [record],
    nextCursor: { consumer: "alaya", token: "seq-2" },
    hasMore: true,
    coverage: {
      intervals: [],
      gaps: [gap],
      hasHistoryGap: true,
    },
  });
  assert.isTrue(page.hasMore);
  assert.throws(() =>
    decodeFeedPage({
      ...page,
      nextCursor: null,
      hasMore: true,
    }),
  );
  assert.throws(() =>
    decodeFeedPage({
      ...page,
      coverage: {
        intervals: [],
        gaps: [gap],
        hasHistoryGap: false,
      },
    }),
  );

  assert.strictEqual(
    decodeFeedError({ _tag: "invalid_cursor", reason: "consumer_mismatch" })._tag,
    "invalid_cursor",
  );
  assert.strictEqual(decodeFeedEvent({ _tag: "facts", page } as unknown)._tag, "facts");
});

it("decodes feed change events strictly without extra properties", () => {
  const page = decodeFeedPage({
    changes: [
      {
        _tag: "fact",
        sequence: 1,
        cursor: { consumer: "automation", token: "c-1" },
        fact: sampleFactRecord,
      },
    ],
    facts: [sampleFactRecord],
    nextCursor: { consumer: "automation", token: "c-1" },
    hasMore: false,
    coverage: {
      intervals: [],
      gaps: [],
      hasHistoryGap: false,
    },
  });
  const factsEvent = decodeFeedEvent({ _tag: "facts", page });
  assert.strictEqual(factsEvent._tag, "facts");

  const resyncEvent = decodeFeedEvent({ _tag: "resync_required", reason: "cursor_expired" });
  assert.strictEqual(resyncEvent._tag, "resync_required");

  assert.throws(() =>
    decodeFeedEvent({ _tag: "resync_required", reason: "cursor_expired", extra: 1 }),
  );
});

it.effect(
  "exercises ObservationFactSink, ObservationTruthQuery, and ObservationChangeFeed ports",
  () =>
    Effect.gen(function* () {
      const subId = ObservationSubscriptionId.make("sub-1");
      let currentVersion = 0;

      const sinkLayer = Layer.succeed(
        ObservationFactSink,
        ObservationFactSink.of({
          commit: (batch, expectedCursorVersion) => {
            const actual = currentVersion === 0 ? null : EntityVersion.make(currentVersion);
            if (expectedCursorVersion !== actual) {
              return Effect.fail({
                _tag: "cursor_version_conflict",
                subscriptionId: batch.subscriptionId,
                expectedCursorVersion,
                actualCursorVersion: actual,
              });
            }
            currentVersion += 1;
            return Effect.succeed(
              decodeReceipt({
                subscriptionId: batch.subscriptionId,
                sourceKind: batch.sourceKind,
                cursor: batch.nextCursor,
                recordedCount: batch.facts.length,
                duplicateCount: 0,
                recordedFacts: batch.facts.map((fact, idx) => ({
                  dedupeKey: fact.dedupeKey,
                  eventId: ObservationEventId.make(`ev-${idx + 1}`),
                  sourceRef: {
                    sourceId: SourceId.make(`src-${idx + 1}`),
                    revision: Revision.make(1),
                  },
                  status: "recorded",
                })),
                committedAt: T1,
                baselineUpdated: batch.baselineSnapshot !== undefined,
              }),
            );
          },
        }),
      );

      const sampleRecord = decodeFactRecord(sampleFactRecord);
      const alayaCursor = decodeFeedCursor({ consumer: "alaya", token: "alaya-1" });
      const truthLayer = Layer.succeed(
        ObservationTruthQuery,
        ObservationTruthQuery.of({
          readTruthSnapshot: ({ subscriptionId }) =>
            Effect.succeed(
              decodeTruthSnapshot({
                subscriptionId,
                sourceKind: ObservationSourceKind.make("vendor.retired-connector"),
                trustTier: "external_untrusted",
                cursor: null,
                coverage: { cursor: null, intervals: [], hasHistoryGap: false, latestGap: null },
                baseline: null,
                entities: [],
                recentFacts: [sampleRecord],
                capturedAt: T1,
              }),
            ),
          listFacts: () =>
            Effect.succeed({
              facts: [sampleRecord],
              nextCursor: null,
              hasMore: false,
              coverage: { intervals: [], gaps: [], hasHistoryGap: false },
            }),
          readCoverage: () =>
            Effect.succeed({
              cursor: null,
              intervals: [],
              hasHistoryGap: false,
              latestGap: null,
            }),
        }),
      );

      const feedLayer = Layer.succeed(
        ObservationChangeFeed,
        ObservationChangeFeed.of({
          readAfter: (scope, afterCursor) => {
            if (afterCursor !== null && afterCursor.consumer !== scope.consumer) {
              return Effect.fail({
                _tag: "invalid_cursor",
                reason: "consumer_mismatch",
              });
            }
            return Effect.succeed(
              decodeFeedPage({
                changes: [
                  {
                    _tag: "fact",
                    sequence: 2,
                    cursor: { consumer: scope.consumer, token: `${scope.consumer}-2` },
                    fact: sampleRecord,
                  },
                ],
                facts: [sampleRecord],
                nextCursor: decodeFeedCursor({
                  consumer: scope.consumer,
                  token: `${scope.consumer}-2`,
                }),
                hasMore: false,
                coverage: { intervals: [], gaps: [], hasHistoryGap: false },
              }),
            );
          },
          subscribe: (scope) =>
            Stream.make(
              decodeFeedEvent({
                _tag: "facts",
                page: {
                  changes: [
                    {
                      _tag: "fact",
                      sequence: 2,
                      cursor: { consumer: scope.consumer, token: `${scope.consumer}-2` },
                      fact: sampleRecord,
                    },
                  ],
                  facts: [sampleRecord],
                  nextCursor: decodeFeedCursor({
                    consumer: scope.consumer,
                    token: `${scope.consumer}-2`,
                  }),
                  hasMore: false,
                  coverage: { intervals: [], gaps: [], hasHistoryGap: false },
                },
              }),
            ),
        }),
      );

      return yield* Effect.gen(function* () {
        const sink = yield* ObservationFactSink;
        const query = yield* ObservationTruthQuery;
        const feed = yield* ObservationChangeFeed;

        const batch = decodeBatch({
          subscriptionId: subId,
          sourceKind: "builtin.webhook",
          facts: [{ dedupeKey: "d-1", occurredAt: T0, summary: "Event 1", payload: { n: 1 } }],
          nextCursor: {
            subscriptionId: subId,
            cursorToken: "tok-1",
            coverageMode: "push_stream",
            coveredFromAt: T0,
            coveredThroughAt: T1,
            historyGap: null,
            syncedAt: T1,
            version: 1,
          },
          coverageInterval: {
            subscriptionId: subId,
            cursorVersion: 1,
            intervalOrdinal: 0,
            coverageMode: "push_stream",
            coveredFromAt: T0,
            coveredThroughAt: T1,
            historyGap: null,
            recordedAt: T1,
          },
        });

        const receipt = yield* sink.commit(batch, null);
        assert.strictEqual(receipt.recordedCount, 1);

        const conflict = yield* Effect.flip(sink.commit(batch, null));
        assert.strictEqual(conflict._tag, "cursor_version_conflict");

        const snapshot = yield* query.readTruthSnapshot({ subscriptionId: subId });
        assert.strictEqual(snapshot.recentFacts[0]?.sourceKind, "vendor.retired-connector");

        const automationScope = decodeConsumerScope({
          consumer: "automation",
          consumerId: "rule-engine",
        });
        const mismatch = yield* Effect.flip(
          feed.readAfter(automationScope, alayaCursor, PositiveInt.make(20)),
        );
        if (mismatch._tag !== "invalid_cursor") {
          assert.fail(`Expected invalid_cursor, got ${mismatch._tag}`);
        }
        assert.strictEqual(mismatch.reason, "consumer_mismatch");

        const page = yield* feed.readAfter(automationScope, null, PositiveInt.make(20));
        assert.strictEqual(page.nextCursor?.consumer, "automation");

        const streamed = yield* Stream.runCollect(feed.subscribe(automationScope, null));
        assert.strictEqual(streamed.length, 1);
      }).pipe(Effect.provide(Layer.mergeAll(sinkLayer, truthLayer, feedLayer)));
    }),
);
