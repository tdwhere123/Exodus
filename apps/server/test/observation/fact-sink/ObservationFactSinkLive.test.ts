import { assert, it } from "@effect/vitest";
import {
  PositiveInt,
  EntityVersion,
  ObservationSubscriptionId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import { ObservationFactSink, type ObservationCommitReceipt } from "@exodus/observation-core/sink";
import {
  makeCalendarCollectorDriver,
  type CalendarReadExchange,
} from "@exodus/connector-calendar/collector";
import { calendarSourceDefinition } from "@exodus/connector-calendar/definition";
import {
  ScopedObservationSubscription,
  type ObservationFactBatch,
} from "@exodus/observation-core/collector";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as builtins,
  layerFromDefinitions,
  ObservationSourceKind,
  type ObservationCursor,
} from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as EventStoreLive from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const decodeCalendarConfig = Schema.decodeUnknownSync(calendarSourceDefinition.configSchema);
const decodeScopedSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription);
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";

import { recordObservationThroughSinkInTx } from "../../../src/observation/fact-sink/observationCommit.ts";
import { updateSubscription } from "../../../src/observation/subscription/subscriptionCrud.ts";
import { readObservationEventBody } from "../../../src/observation/truth/observationSourceReader.ts";
import { readSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import {
  batch,
  externalKind,
  later,
  ledgerSourceRegistry,
  memoryLedger,
  observedAt,
  readCounts,
  seedSubscription,
  subscriptionId,
} from "../truth/observationLedger.testkit.ts";

it.effect(
  "writes formal facts, cursor versions, and projections for built-in and namespaced sources",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* ObservationFactSink;
      const query = yield* ObservationTruthQuery;
      const kinds = [
        ["schedule", builtins.schedule],
        ["webhook", builtins.webhook],
        ["pull_request", builtins.pullRequest],
        ["issue", builtins.issue],
        ["workflow", builtins.workflow],
        ["host_perception", builtins.hostPerception],
        [externalKind, externalKind],
      ] as const;
      for (const [storedKind, sourceKind] of kinds) {
        const id = ObservationSubscriptionId.make(storedKind);
        yield* seedSubscription(id, storedKind);
        const receipt = yield* sink.commit(
          batch(["item"], 1, { subscriptionId: id, sourceKind }),
          null,
        );
        assert.equal(receipt.cursor.version, 1);
        assert.equal(receipt.recordedCount, 1);
        const [source] = yield* sql`
        SELECT r.native_id AS eventId, r.publication_status AS status, e.source_revision AS revision
        FROM exodus_source_refs r JOIN exodus_observation_events e ON e.source_id = r.source_id
        WHERE r.source_id = ${receipt.recordedFacts[0]!.sourceRef.sourceId}
      `;
        assert.deepEqual(source, {
          eventId: receipt.recordedFacts[0]!.eventId,
          status: "committed",
          revision: 1,
        });
        const truth = yield* query.readTruthSnapshot({ subscriptionId: id });
        assert.equal(truth.sourceKind, sourceKind);
        assert.equal(truth.cursor?.coverageMode, "push_stream");
      }
      assert.deepEqual(yield* readCounts, {
        sources: 7,
        events: 7,
        changes: 14,
        cursors: 7,
        intervals: 7,
        entities: 0,
        projections: 21,
      });
    }).pipe(Effect.provide(memoryLedger)),
);

it.effect("keeps a removed connector's facts readable and refuses further commits", () =>
  Effect.gen(function* () {
    const sourceKind = ObservationSourceKind.make("connector.retired-feed");
    yield* seedSubscription(subscriptionId, sourceKind);
    const sink = yield* ObservationFactSink;
    const query = yield* ObservationTruthQuery;
    const scope = { subscriptionId, sourceKind };
    const first = yield* sink
      .commit(batch(["archived"], 1, scope), null)
      .pipe(Effect.provide(ledgerSourceRegistry(sourceKind)));
    const before = yield* readCounts;

    assert.deepEqual(
      yield* Effect.flip(sink.commit(batch(["new"], 2, scope), first.cursor.version)),
      {
        _tag: "unsupported_source_kind",
        subscriptionId,
        sourceKind,
      },
    );
    const truth = yield* query.readTruthSnapshot({ subscriptionId });
    assert.deepEqual(
      truth.recentFacts.map(({ dedupeKey }) => dedupeKey),
      ["archived"],
    );
    assert.equal(truth.cursor?.version, first.cursor.version);
    const feed = yield* ObservationChangeFeed;
    const page = yield* feed.readAfter(
      { ...scope, consumer: "automation", consumerId: "retired-source" },
      null,
      PositiveInt.make(8),
    );
    assert.deepEqual(
      page.facts.map(({ dedupeKey }) => dedupeKey),
      ["archived"],
    );
    assert.deepEqual(yield* readCounts, before);
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect("accepts reused dedupe keys and earlier entity times after credential rotation", () =>
  Effect.gen(function* () {
    const sourceKind = builtins.webhook;
    yield* seedSubscription(subscriptionId, sourceKind);
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* ObservationFactSink;
    const query = yield* ObservationTruthQuery;
    const scope = { subscriptionId, sourceKind };
    const first = yield* sink.commit(
      {
        ...batch(["same"], 1, scope),
        baselineSnapshot: {
          baselineId: "prior-target",
          capturedAt: later,
          replacesPriorBaseline: true,
          entities: [],
        },
      },
      null,
    );

    const changed = yield* sql.withTransaction(
      updateSubscription(
        {
          command: "observation.subscription.update",
          requestId: RequestId.make("rotate"),
          expectedVersion: EntityVersion.make(1),
          payload: { subscriptionId, credentialScopeKey: "new-credentials" },
        },
        later,
        undefined,
      ),
    );
    assert.isTrue(changed.baselineReset);

    const input = batch(["same"], 3, scope);
    const second = yield* sink.commit(
      {
        ...input,
        facts: input.facts.map((fact) => ({ ...fact, entityKey: "current", stateSnapshot: "new" })),
      },
      EntityVersion.make(2),
    );

    assert.equal(second.recordedCount, 1);
    assert.notDeepEqual(second.recordedFacts[0]?.sourceRef, first.recordedFacts[0]?.sourceRef);
    const truth = yield* query.readTruthSnapshot({ subscriptionId });
    assert.isNull(truth.baseline);
    assert.deepEqual(
      truth.entities.map(({ state }) => state),
      ["new"],
    );
    assert.deepEqual(
      truth.recentFacts.map(({ dedupeKey }) => dedupeKey),
      ["same", "same"],
    );
    assert.deepEqual(
      yield* sql`
      SELECT dedupe_key AS dedupeKey, collection_generation AS generation
      FROM exodus_observation_events WHERE is_baseline = 0 ORDER BY collection_generation
    `,
      [
        { dedupeKey: "same", generation: 1 },
        { dedupeKey: "same", generation: 2 },
      ],
    );
    assert.deepEqual(
      yield* sql`
      SELECT collection_generation AS generation FROM exodus_observation_baselines
    `,
      [{ generation: 1 }],
    );
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "keeps distinct notification views when credentials rotate and an upstream key is reused",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sourceKind = builtins.webhook;
      yield* seedSubscription(subscriptionId, sourceKind);
      const subscription = yield* readSubscriptionInTx(subscriptionId);
      if (subscription === undefined) return yield* Effect.die("Expected the seeded subscription");
      const input = {
        sourceKind,
        fact: {
          dedupeKey: "same-upstream-key",
          occurredAt: observedAt,
          summary: "Observed",
          payload: {},
        },
        now: observedAt,
        cursorValue: "position",
        coverage: {
          coverageMode: "push_stream",
          coveredFromAt: observedAt,
          coveredThroughAt: observedAt,
          historyGap: null,
        },
        notificationView: true,
      } as const;
      const first = yield* recordObservationThroughSinkInTx({ ...input, subscription });
      const rotated = yield* sql.withTransaction(
        updateSubscription(
          {
            command: "observation.subscription.update",
            requestId: RequestId.make("rotate-notification-target"),
            expectedVersion: subscription.version,
            payload: { subscriptionId, credentialScopeKey: "rotated-credentials" },
          },
          later,
          undefined,
        ),
      );
      const second = yield* recordObservationThroughSinkInTx({
        ...input,
        now: later,
        subscription: rotated.subscription,
      });
      assert.equal(first.kind, "recorded");
      assert.equal(second.kind, "recorded");
      assert.notEqual(first.event.eventId, second.event.eventId);
      assert.deepEqual(
        yield* sql`
        SELECT e.collection_generation AS generation, e.dedupe_key AS dedupeKey,
          e.event_id AS eventId, d.coalesce_key AS coalesceKey
        FROM exodus_observation_events e
        JOIN exodus_observation_deliveries d
          ON d.subscription_id = e.subscription_id AND json_extract(d.event_ids_json, '$[0]') = e.event_id
        WHERE e.subscription_id = ${subscriptionId} AND d.channel = 'notification_view'
        ORDER BY e.collection_generation
      `,
        [first.event, second.event].map(({ eventId }, index) => ({
          generation: index + 1,
          dedupeKey: input.fact.dedupeKey,
          eventId,
          coalesceKey: eventId,
        })),
      );
    }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "deduplicates within and across batches and rejects a stale replay without advancing coverage",
  () =>
    Effect.gen(function* () {
      yield* seedSubscription();
      const sink = yield* ObservationFactSink;
      const input = batch(["same", "same"]);
      const first = yield* sink.commit(input, null);
      assert.equal(first.recordedCount, 1);
      assert.equal(first.duplicateCount, 1);
      assert.equal(first.recordedFacts[0]?.eventId, first.recordedFacts[1]?.eventId);
      const beforeReplay = yield* readCounts;
      assert.equal((yield* Effect.flip(sink.commit(input, null)))._tag, "cursor_version_conflict");
      assert.deepEqual(yield* readCounts, beforeReplay);
      const second = yield* sink.commit(batch(["same", "new"], 2), first.cursor.version);
      assert.equal(second.recordedCount, 1);
      assert.equal(second.duplicateCount, 1);
      assert.deepEqual(second.recordedFacts[0]?.sourceRef, first.recordedFacts[0]?.sourceRef);
      assert.deepEqual(yield* readCounts, {
        sources: 2,
        events: 2,
        changes: 4,
        cursors: 1,
        intervals: 2,
        entities: 0,
        projections: 6,
      });
    }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "allows one concurrent cursor CAS winner and rolls late failures back with their notifications",
  () =>
    Effect.gen(function* () {
      yield* seedSubscription();
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* ObservationFactSink;
      const eventStore = yield* OrchestrationEventStore;
      const { commits } = yield* eventStore.subscribeExodusCommits;
      const attempts = yield* Effect.forEach(
        ["first", "second"],
        (key) => Effect.result(sink.commit(batch([key]), null)),
        { concurrency: 2 },
      );
      assert.lengthOf(
        attempts.filter(({ _tag }) => _tag === "Success"),
        1,
      );
      const failure = attempts.find((result) => result._tag === "Failure");
      assert.deepEqual(failure?.failure, {
        _tag: "cursor_version_conflict",
        subscriptionId,
        expectedCursorVersion: null,
        actualCursorVersion: EntityVersion.make(1),
      });
      assert.equal((yield* PubSub.takeUpTo(commits, 2)).length, 1);
      assert.equal((yield* PubSub.takeUpTo(commits, 2)).length, 0);
      const before = yield* readCounts;
      const version = EntityVersion.make(1);
      yield* sql`
      CREATE TRIGGER fail_coverage BEFORE INSERT ON exodus_observation_coverage_intervals
      BEGIN SELECT RAISE(ABORT, 'forced late failure'); END
    `;
      const error = yield* Effect.flip(sink.commit(batch(["rolled-back"], 2), version));
      assert.equal(error._tag, "internal_fault");
      assert.deepEqual(yield* readCounts, before);
      assert.equal((yield* PubSub.takeUpTo(commits, 2)).length, 0);
      yield* sql`DROP TRIGGER fail_coverage`;
      yield* Effect.flip(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sink.commit(batch(["nested"], 2), version);
            assert.equal((yield* PubSub.takeUpTo(commits, 2)).length, 0);
            return yield* Effect.fail("rollback outer transaction");
          }),
        ),
      );
      assert.deepEqual(yield* readCounts, before);
      assert.equal((yield* PubSub.takeUpTo(commits, 2)).length, 0);
      assert.equal((yield* sink.commit(batch(["retry"], 2), version)).cursor.version, 2);
      assert.equal((yield* PubSub.takeUpTo(commits, 2)).length, 1);
    }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "rejects missing, inactive, and wrong-kind subscriptions before changing their ledger",
  () =>
    Effect.gen(function* () {
      const sink = yield* ObservationFactSink;
      const input = batch(["article"]);
      assert.equal((yield* Effect.flip(sink.commit(input, null)))._tag, "subscription_not_found");
      yield* seedSubscription(subscriptionId, externalKind, "paused");
      assert.deepEqual(yield* Effect.flip(sink.commit(input, null)), {
        _tag: "subscription_inactive",
        subscriptionId,
        status: "paused",
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_observation_subscriptions SET status = 'active' WHERE subscription_id = ${subscriptionId}`;
      assert.equal(
        (yield* Effect.flip(sink.commit({ ...input, sourceKind: builtins.webhook }, null)))._tag,
        "unsupported_source_kind",
      );
      assert.deepEqual(yield* readCounts, {
        sources: 0,
        events: 0,
        changes: 0,
        cursors: 0,
        intervals: 0,
        entities: 0,
        projections: 0,
      });
    }).pipe(Effect.provide(memoryLedger)),
);

it.effect("records a coverage gap and replaces current truth with a formal baseline witness", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    const sink = yield* ObservationFactSink;
    const query = yield* ObservationTruthQuery;
    const initial = batch(["old"]);
    const first = yield* sink.commit(
      {
        ...initial,
        facts: initial.facts.map((fact) => ({
          ...fact,
          entityKey: "old",
          stateSnapshot: { open: true },
        })),
      },
      null,
    );
    const historyGap = {
      reason: "Retention expired",
      detectedAt: later,
      gapFromAt: observedAt,
      gapThroughAt: later,
    };
    const baselineSnapshot = {
      baselineId: "replacement",
      capturedAt: later,
      replacesPriorBaseline: true,
      entities: [{ entityKey: "current", state: { open: false }, observedAt: later }],
    };
    const replaced = yield* sink.commit(
      { ...batch([], 2), historyGap, baselineSnapshot },
      first.cursor.version,
    );
    assert.isTrue(replaced.baselineUpdated);
    assert.equal(replaced.recordedCount, 0);
    const truth = yield* query.readTruthSnapshot({ subscriptionId });
    assert.deepEqual(truth.baseline, baselineSnapshot);
    assert.deepEqual(truth.coverage.latestGap, historyGap);
    assert.deepEqual(truth.coverage.intervals[1]?.historyGap, historyGap);
    assert.deepEqual(
      truth.entities.map(({ entityKey, state }) => ({ entityKey, state })),
      [{ entityKey: "current", state: { open: false } }],
    );
    const source = yield* lookupFormalSource(truth.entities[0]!.sourceRef.sourceId);
    assert.equal(source?.publicationStatus, "committed");
    const body = yield* readObservationEventBody(source!, { offset: 0, limit: 10_000 });
    assert.equal(body.kind, "page");
    if (body.kind === "page") assert.deepEqual(JSON.parse(body.text), baselineSnapshot);
    assert.deepEqual(
      truth.recentFacts.map(({ dedupeKey }) => dedupeKey),
      ["old"],
    );
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect("preserves distinct reported and interval gaps at the same cursor version", () =>
  Effect.gen(function* () {
    yield* seedSubscription();
    const sink = yield* ObservationFactSink;
    const query = yield* ObservationTruthQuery;
    const input = batch([]);
    const intervalGap = {
      reason: "Prior gap",
      detectedAt: observedAt,
      gapFromAt: null,
      gapThroughAt: observedAt,
    };
    const historyGap = {
      reason: "Retention expired",
      detectedAt: later,
      gapFromAt: observedAt,
      gapThroughAt: later,
    };
    yield* sink.commit(
      {
        ...input,
        coverageInterval: { ...input.coverageInterval, historyGap: intervalGap },
        historyGap,
      },
      null,
    );
    const coverage = yield* query.readCoverage(subscriptionId);
    assert.deepEqual(
      coverage.intervals.map(({ historyGap }) => historyGap),
      [intervalGap, historyGap],
    );
    assert.deepEqual(coverage.latestGap, historyGap);
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "keeps calendar entity aligned across incremental A->B->A->B edits and deduplicates replays (I6)",
  () => {
    const calendarLedger = Layer.merge(
      ObservationFactSinkLive.layer,
      ObservationFeedLive.layer,
    ).pipe(
      Layer.provideMerge(EventStoreLive.layer),
      Layer.provide(layerFromDefinitions([calendarSourceDefinition])),
      Layer.provideMerge(SqlitePersistence.layerMemory),
    );
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* ObservationFactSink;
      const query = yield* ObservationTruthQuery;
      const calSubId = ObservationSubscriptionId.make("calendar-i6");
      yield* seedSubscription(calSubId, calendarSourceDefinition.kind);

      const now = yield* DateTime.now;
      const startsAt = DateTime.formatIso(DateTime.add(now, { days: 2 }));
      const endsAt = DateTime.formatIso(DateTime.add(now, { days: 2, hours: 1 }));
      const states = [
        { summary: "State A", token: "sync-1" },
        { summary: "State B", token: "sync-2" },
        { summary: "State A", token: "sync-3" },
        { summary: "State B", token: "sync-4" },
        // Unchanged replay of State B on the next poll
        { summary: "State B", token: "sync-5" },
      ] as const;
      let stepIndex = 0;
      const exchange: CalendarReadExchange = {
        perform: () => {
          const current = states[stepIndex]!;
          return Effect.succeed({
            status: 200,
            headers: {},
            body: new TextEncoder().encode(
              JSON.stringify({
                items: [
                  {
                    id: "g-1",
                    iCalUID: "uid-i6",
                    status: "confirmed",
                    summary: current.summary,
                    start: { dateTime: startsAt },
                    end: { dateTime: endsAt },
                  },
                ],
                nextSyncToken: current.token,
              }),
            ),
          });
        },
      };
      const driver = makeCalendarCollectorDriver(exchange);
      const config = decodeCalendarConfig({
        access: "google",
        accountId: "gcal-i6",
        reminderLeadMinutes: 0,
      });
      const scope = decodeScopedSubscription({
        subscriptionId: calSubId,
        hostScope: {
          owner: { kind: "user_private", id: "user" },
          credentialScopeKey: "credentials",
          projectId: null,
          exclusiveBotId: null,
        },
        sourceKind: calendarSourceDefinition.kind,
        trustTier: calendarSourceDefinition.trustTier,
        configVersion: calendarSourceDefinition.configVersion,
        config,
        normalizedTarget: calendarSourceDefinition.normalizeTarget(config),
        normalizedFilter: calendarSourceDefinition.normalizeFilter(config),
        audience: { kind: "user_private", id: "user" },
        version: PositiveInt.make(1),
        cursor: null,
      });
      const collectBudget = { maxFacts: PositiveInt.make(16), timeoutMs: PositiveInt.make(5_000) };

      let cursor: ObservationCursor | null = null;
      let checkpoint: string | null = null;
      let lastBatch: ObservationFactBatch | null = null;
      const revisions: string[] = [];

      // Commit 4 distinct transitions: A -> B -> A -> B
      for (stepIndex = 0; stepIndex < 4; stepIndex += 1) {
        const collected: {
          readonly batch: ObservationFactBatch;
          readonly checkpoint: string | null;
        } = yield* driver.collectCheckpoint(scope, cursor, collectBudget, checkpoint, 1);
        const receipt: ObservationCommitReceipt = yield* sink.commit(
          collected.batch,
          cursor?.version ?? null,
        );
        assert.equal(receipt.recordedCount, 1);
        assert.equal(receipt.duplicateCount, 0);
        const stateSnapshot = collected.batch.facts[0]?.stateSnapshot as
          | { readonly revision?: string }
          | undefined;
        assert.isString(stateSnapshot?.revision);
        revisions.push(stateSnapshot!.revision!);
        if (stepIndex === 3) lastBatch = collected.batch;
        cursor = receipt.cursor;
        checkpoint = collected.checkpoint;
      }

      // A and B revisions alternate: rev[0] === rev[2] (A), rev[1] === rev[3] (B), rev[0] !== rev[1]
      assert.equal(revisions[0], revisions[2]);
      assert.equal(revisions[1], revisions[3]);
      assert.notEqual(revisions[0], revisions[1]);

      // Entity must reflect final State B, NOT stuck at State A.
      const truthAfterB = yield* query.readTruthSnapshot({ subscriptionId: calSubId });
      assert.equal(truthAfterB.cursor?.version, 4);
      assert.equal(truthAfterB.entities.length, 1);
      assert.deepEqual(
        (truthAfterB.entities[0]!.state as { readonly revision?: string }).revision,
        revisions[3],
      );

      // Replaying batch 4 (duplicate batch) fails with cursor_version_conflict without duplicating events.
      const replayError = yield* sink.commit(lastBatch!, EntityVersion.make(3)).pipe(Effect.flip);
      assert.equal(replayError._tag, "cursor_version_conflict");

      // Next upstream poll returning unchanged State B records 0 new facts and keeps entity at B.
      stepIndex = 4;
      const unchanged = yield* driver.collectCheckpoint(
        scope,
        cursor,
        collectBudget,
        checkpoint,
        1,
      );
      const unchangedReceipt = yield* sink.commit(unchanged.batch, cursor?.version ?? null);
      assert.equal(unchangedReceipt.recordedCount, 0);
      assert.equal(unchangedReceipt.duplicateCount, 0);

      // Exactly 4 non-baseline events recorded (1 created + 3 updated), no duplicate notifications.
      const events = yield* sql<{ summaryTitle: string; factKind: string }>`
        SELECT summary_title AS summaryTitle, json_extract(payload_json, '$.factKind') AS factKind
        FROM exodus_observation_events
        WHERE subscription_id = ${calSubId} AND is_baseline = 0
        ORDER BY rowid ASC
      `;
      assert.deepEqual(events, [
        { summaryTitle: "State A", factKind: "event_created" },
        { summaryTitle: "State B", factKind: "event_updated" },
        { summaryTitle: "State A", factKind: "event_updated" },
        { summaryTitle: "State B", factKind: "event_updated" },
      ]);

      const finalTruth = yield* query.readTruthSnapshot({ subscriptionId: calSubId });
      assert.deepEqual(
        (finalTruth.entities[0]!.state as { readonly revision?: string }).revision,
        revisions[3],
      );
    }).pipe(Effect.provide(calendarLedger));
  },
);
