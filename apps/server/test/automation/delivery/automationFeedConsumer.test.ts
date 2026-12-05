import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  NonNegativeInt,
  ObservationRuleId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  createRuleInTx,
  ObservationProcessGeneration,
} from "../../../src/observation/truth/observationStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import {
  batch,
  ledger,
  memoryLedger,
  observedAt,
  seedSubscription,
} from "../../observation/truth/observationLedger.testkit.ts";

const subscriptionId = ObservationSubscriptionId.make("automation-feed-test");
const overrides = { subscriptionId, sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.workflow };

const seedRule = (id: string, resumeAfterSequence: number | null = null) =>
  createRuleInTx({
    ruleId: ObservationRuleId.make(id),
    subscriptionId,
    executorKind: "deterministic_workflow",
    workflowName: "observe",
    responsibleBotId: null,
    targetProjectId: null,
    creatorKind: "user",
    grantId: null,
    grantRevision: null,
    pendingProposal: null,
    resumeAfterSequence:
      resumeAfterSequence === null ? null : NonNegativeInt.make(resumeAfterSequence),
    action: {
      schemaVersion: 1,
      executorKind: "deterministic_workflow",
      subject: "Observe",
      params: {},
      toolIds: [],
      audience: { kind: "user_private" },
    },
    coalesceWindowMs: 0,
    offlineCatchupEnabled: false,
    maxWakesPerWindow: 10,
    quotaWindowMs: 1_000,
    status: "active",
    createdAt: observedAt,
    updatedAt: observedAt,
  });

const deliveryRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ dedupeKey: string; ruleId: string }>`
    SELECT e.dedupe_key AS dedupeKey, d.rule_id AS ruleId FROM exodus_observation_deliveries d
    JOIN json_each(d.event_ids_json) m
    JOIN exodus_observation_events e ON e.event_id = m.value
    WHERE d.channel = 'deterministic_execution' AND d.subscription_id = ${subscriptionId}
    ORDER BY d.rowid, m.key
  `;
});
const deliveries = Effect.map(deliveryRows, (rows) => rows.map(({ dedupeKey }) => ({ dedupeKey })));

const position = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [cursor] = yield* sql<{ sequence: number }>`
    SELECT sequence FROM exodus_observation_consumer_cursors
    WHERE consumer_kind = 'automation' AND consumer_id = 'automation'
  `;
  return cursor?.sequence;
});

it.effect(
  "queues committed facts once and resumes the durable Automation cursor after reopening SQLite",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(observedAt));
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const filename = (yield* Path.Path).join(directory, "automation.sqlite");
      const live = ledger.pipe(Layer.provideMerge(SqlitePersistence.layerFromPath(filename)));

      const initial = yield* Effect.gen(function* () {
        yield* seedSubscription(subscriptionId, overrides.sourceKind);
        yield* seedRule("feed-rule");
        const sink = yield* ObservationFactSink;
        const receipt = yield* sink.commit(batch(["first", "second"], 1, overrides), null);
        assert.deepEqual(yield* deliveries, []);
        yield* drainAutomationFeed();
        assert.deepEqual(yield* deliveries, [{ dedupeKey: "first" }, { dedupeKey: "second" }]);
        return { version: receipt.cursor.version, sequence: yield* position };
      }).pipe(Effect.provide(live));

      yield* Effect.gen(function* () {
        assert.equal(yield* position, initial.sequence);
        yield* drainAutomationFeed();
        assert.deepEqual(yield* deliveries, [{ dedupeKey: "first" }, { dedupeKey: "second" }]);
        const sink = yield* ObservationFactSink;
        yield* sink.commit(batch(["third"], 2, overrides), initial.version);
        yield* Effect.all([drainAutomationFeed(), drainAutomationFeed()], { concurrency: 2 });
        assert.deepEqual(yield* deliveries, [
          { dedupeKey: "first" },
          { dedupeKey: "second" },
          { dedupeKey: "third" },
        ]);
        assert.isAbove((yield* position) ?? 0, initial.sequence ?? 0);
      }).pipe(Effect.provide(live));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("queues only rules whose resume boundary precedes the committed fact", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(observedAt));
    yield* seedSubscription(subscriptionId, overrides.sourceKind);
    yield* seedRule("always");
    const sink = yield* ObservationFactSink;
    const first = yield* sink.commit(batch(["at-boundary"], 1, overrides), null);
    const [recorded] = first.recordedFacts;
    if (recorded === undefined) return yield* Effect.die("Expected a committed fact");
    const sql = yield* SqlClient.SqlClient;
    const [change] = yield* sql<{ sequence: number }>`
      SELECT sequence FROM exodus_observation_changes WHERE event_id = ${recorded.eventId}
    `;
    if (change === undefined) return yield* Effect.die("Expected the fact's ledger sequence");
    yield* seedRule("resumed", change.sequence);

    yield* drainAutomationFeed();
    assert.deepEqual(yield* deliveryRows, [{ dedupeKey: "at-boundary", ruleId: "always" }]);

    yield* sink.commit(batch(["after-boundary"], 2, overrides), first.cursor.version);
    yield* drainAutomationFeed();
    assert.sameDeepMembers(
      [...(yield* deliveryRows)],
      [
        { dedupeKey: "at-boundary", ruleId: "always" },
        { dedupeKey: "after-boundary", ruleId: "always" },
        { dedupeKey: "after-boundary", ruleId: "resumed" },
      ],
    );
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect(
  "migrates legacy resume fences while preserving a bucket whose replay rows were pruned",
  () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 22 });
      yield* TestClock.setTime(Date.parse(observedAt));
      yield* seedSubscription(subscriptionId, overrides.sourceKind);
      const sink = yield* ObservationFactSink;
      const sql = yield* SqlClient.SqlClient;
      const duringPause = yield* sink.commit(batch(["paused"], 1, overrides), null);
      yield* drainAutomationFeed();
      const [replay] = yield* sql<{ sequence: number }>`
      SELECT max(sequence) AS sequence FROM orchestration_events
      WHERE aggregate_kind = 'exodus_observation'
    `;
      yield* seedRule("queued");
      const afterResume = yield* sink.commit(
        batch(["eligible"], 2, overrides),
        duringPause.cursor.version,
      );
      yield* drainAutomationFeed();
      assert.deepEqual(yield* deliveryRows, [{ dedupeKey: "eligible", ruleId: "queued" }]);
      yield* seedRule("no-bucket", replay!.sequence);
      yield* seedRule("without-fence");
      yield* sql`
      UPDATE exodus_observation_rules SET resume_after_sequence = ${replay!.sequence}
      WHERE rule_id = 'queued'
    `;
      yield* sql`
      DELETE FROM orchestration_events WHERE aggregate_kind = 'exodus_observation'
        AND json_extract(payload_json, '$.entity.entity') = 'event'
    `;
      const [positions] = yield* sql<{ eligible: number; head: number }>`
      SELECT max(CASE WHEN event_id = ${afterResume.recordedFacts[0]!.eventId} THEN sequence END)
        AS eligible, max(sequence) AS head
      FROM exodus_observation_changes WHERE subscription_id = ${subscriptionId}
    `;
      assert.deepEqual(yield* runMigrations(), [
        [23, "AutomationResumeFactSequence"],
        [24, "SourceChangeSequence"],
        [25, "SpaceLayoutAndDraftProposals"],
        [26, "DraftProposalApplyClaim"],
        [27, "WorkOriginConfirmation"],
        [28, "ExternalAccounts"],
        [29, "HostGrantsAndBindingEnvironment"],
        [30, "WorkOriginNoticeReceipts"],
        [31, "VoiceProfileAndUsageLedger"],
        [32, "RemoteWorkerPlacement"],
      ]);
      assert.deepEqual(
        yield* sql`
      SELECT rule_id AS id, resume_after_sequence AS fence FROM exodus_observation_rules ORDER BY id
    `,
        [
          { id: "no-bucket", fence: positions!.head },
          { id: "queued", fence: positions!.eligible - 1 },
          { id: "without-fence", fence: null },
        ],
      );
    }).pipe(
      Effect.provide(
        ledger.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
      ),
    ),
);

it.effect(
  "suppresses facts left unconsumed across restart and queues new facts for the same rule",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(observedAt));
      const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const filename = (yield* Path.Path).join(directory, "automation-restart.sqlite");
      const live = ledger.pipe(Layer.provideMerge(SqlitePersistence.layerFromPath(filename)));

      const version = yield* Effect.gen(function* () {
        yield* seedSubscription(subscriptionId, overrides.sourceKind);
        yield* seedRule("offline-disabled");
        const sink = yield* ObservationFactSink;
        const receipt = yield* sink.commit(batch(["before-restart"], 1, overrides), null);
        assert.deepEqual(yield* deliveries, []);
        assert.isUndefined(yield* position);
        return receipt.cursor.version;
      }).pipe(
        Effect.provide(live),
        Effect.provideService(ObservationProcessGeneration, "first-process"),
      );

      yield* Effect.gen(function* () {
        const sink = yield* ObservationFactSink;
        yield* sink.commit(batch(["after-restart"], 2, overrides), version);
        yield* drainAutomationFeed();
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`
        SELECT e.dedupe_key AS dedupeKey, d.status, json_extract(d.coalesce_key, '$.offline') AS offline
        FROM exodus_observation_deliveries d
        JOIN exodus_observation_events e ON e.event_id = json_extract(d.event_ids_json, '$[0]')
        WHERE d.rule_id = 'offline-disabled' ORDER BY d.rowid
      `,
          [
            { dedupeKey: "before-restart", status: "suppressed_offline", offline: 1 },
            { dedupeKey: "after-restart", status: "pending", offline: 0 },
          ],
        );
      }).pipe(
        Effect.provide(live),
        Effect.provideService(ObservationProcessGeneration, "second-process"),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);
