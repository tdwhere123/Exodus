import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { webhookSourceDefinition } from "@exodus/connector-webhook/definition";
import {
  EntityVersion,
  ObservationCorrelationId,
  ObservationDeliveryId,
  ObservationSubscriptionId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import { ObservationChangeFeed, ObservationTruthQuery } from "@exodus/observation-core/feed";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import { layerWebhookObservationConnector } from "../../../src/composition/connectors/webhookObservationConnector.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import * as Scheduler from "../../../src/platform/clock/Scheduler.ts";
import { makeTriggerAccounting } from "../../../src/workflow/observation/triggerAccounting.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { initialOpenedCursorCoverage } from "../../../src/workflow/run/Workflows.ts";
import {
  grantProject,
  layer as authorizationLayer,
  mainCaller,
  otherCaller,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
} from "../../access/session/Authorization.testkit.ts";
import { lookupFormalSource, openSourceReader } from "../../../src/source/reader/SourceReader.ts";
import {
  openObservationSourceReader,
  readObservationEventBody,
} from "../../../src/observation/truth/observationSourceReader.ts";
import {
  advanceScheduledSubscriptionInTx,
  createSubscriptionInTx,
  findSharedSubscriptionsInTx,
  listDueSubscriptionsInTx,
  nextBotlessScheduleDueAt,
  readCursorInTx,
  readSubscriptionInTx,
  recordCorrelationInTx,
  recordDeliveryInTx,
  recordObservationFactInTx,
  recordObservationFactsInTx,
  updateSubscriptionStatusInTx,
  upsertCursorInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { makeScheduledObservation } from "../../../src/automation/delivery/scheduledObservation.ts";
import {
  ingestFirstClassWebhook,
  recordWebhookObservation,
  webhookCredentialScopeKey,
} from "../../../src/automation/delivery/webhookObservation.ts";
import { memoryLedger, seedObservationProject } from "./observationLedger.testkit.ts";

const createdAt = "2026-11-26T00:00:00.000Z";
const firstDue = "2026-11-26T00:01:00.000Z";
const secondDue = "2026-11-26T00:02:00.000Z";
const thirdDue = "2026-11-26T00:03:00.000Z";
const fourthDue = "2026-11-26T00:04:00.000Z";
const fifthDue = "2026-11-26T00:05:00.000Z";

const subscription = (id: string, overrides: Partial<ObservationSubscription> = {}) =>
  ({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: "schedule",
    targetKey: "schedule:review",
    credentialScopeKey: "user:personal",
    filterDigest: "interval:60000",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: { type: "interval", everyMs: 60_000 },
    nextDueAt: firstDue,
    status: "active",
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  }) satisfies Omit<ObservationSubscription, "version">;

const fact = (
  sub: Pick<ObservationSubscription, "subscriptionId" | "version">,
  dedupeKey: string,
) =>
  ({
    subscriptionId: sub.subscriptionId,
    expectedSubscriptionVersion: sub.version,
    dedupeKey,
    occurredAt: firstDue,
    receivedAt: secondDue,
    relayReceivedAt: null,
    summaryTitle: "Observation received",
    payload: { state: "resolved 🌿" },
    createdAt: secondDue,
    cursor: {
      expectedVersion: null,
      cursorValue: dedupeKey,
      coverageMode: "latest_snapshot",
      coveredFromAt: firstDue,
      coveredThroughAt: firstDue,
      gapReason: null,
      lastSyncAt: secondDue,
    },
    notificationView: true,
  }) satisfies Parameters<typeof recordObservationFactInTx>[0];

it.effect(
  "rebuilds scheduler hints after restart and records one fact per scheduled occurrence",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sub = yield* createSubscriptionInTx(subscription("timed"));
      yield* TestClock.setTime(Date.parse(firstDue) - 5_000);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const runner = makeScheduledObservation();
          yield* runner.register;
          yield* TestClock.setTime(Date.parse(firstDue));
          yield* runner.runDueWork();
          assert.equal((yield* readCursorInTx(sub.subscriptionId))?.cursorValue, firstDue);
        }).pipe(Effect.provide(Scheduler.layer)),
      );

      yield* TestClock.setTime(Date.parse(thirdDue));
      const restarted = makeScheduledObservation();
      yield* Effect.all([restarted.runDueWork(), restarted.runDueWork()], { concurrency: 2 });
      yield* restarted.runDueWork();
      const rows = yield* sql<{ eventId: string; sourceId: string; due: string; version: number }>`
      SELECT e.event_id AS eventId, e.source_id AS sourceId, e.dedupe_key AS due, s.version
      FROM exodus_observation_events e JOIN exodus_observation_subscriptions s USING (subscription_id)
      ORDER BY e.occurred_at
    `;
      assert.deepEqual(
        rows.map(({ due }) => due),
        [firstDue, secondDue, thirdDue],
      );
      for (const row of rows) {
        const source = yield* lookupFormalSource(SourceId.make(row.sourceId));
        assert.deepEqual(source?.locator, {
          kind: "environment_event",
          subscriptionId: sub.subscriptionId,
          eventId: row.eventId,
        });
        assert.deepEqual(source?.owner, { kind: "user_private" });
        assert.deepEqual(source?.author, { kind: "system" });
        assert.equal(source?.metadata?.resourceKind, "event");
      }
      assert.deepEqual(
        yield* sql`
      SELECT channel, status, coalesce_key FROM exodus_observation_deliveries ORDER BY coalesce_key
    `,
        rows
          .map(({ eventId }) => eventId)
          .toSorted()
          .map((eventId) => ({
            channel: "notification_view",
            status: "delivered",
            coalesce_key: eventId,
          })),
      );
      assert.include(yield* readCursorInTx(sub.subscriptionId), {
        cursorValue: thirdDue,
        coverageMode: "full_catchup",
        coveredFromAt: firstDue,
        coveredThroughAt: thirdDue,
        version: EntityVersion.make(3),
      });
      assert.deepEqual(yield* sql`SELECT next_due_at FROM exodus_observation_subscriptions`, [
        { next_due_at: fourthDue },
      ]);
      assert.deepEqual(yield* sql`SELECT count(*) AS total FROM exodus_bots`, [{ total: 0 }]);
      assert.deepEqual(
        yield* sql`SELECT count(*) AS total FROM exodus_domain_events WHERE aggregate_kind = 'thread'`,
        [{ total: 0 }],
      );
      yield* TestClock.setTime(Date.parse(fourthDue));
      yield* restarted.runDueWork();
      assert.equal((yield* readCursorInTx(sub.subscriptionId))?.cursorValue, fourthDue);
      assert.deepEqual(
        yield* sql`SELECT count(*) AS total FROM exodus_domain_events WHERE aggregate_kind = 'thread'`,
        [{ total: 0 }],
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("records clean full coverage after a catchup gap", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sub = yield* createSubscriptionInTx(subscription("gap"));
    yield* TestClock.setTime(Date.parse(fourthDue));
    const runner = makeScheduledObservation({ maxCatchupOccurrences: 2 });
    yield* runner.runDueWork();
    const gap = yield* readCursorInTx(sub.subscriptionId);
    assert.include(gap, {
      coverageMode: "history_gap",
      coveredFromAt: fourthDue,
      coveredThroughAt: fourthDue,
    });
    assert.include(gap?.gapReason, "exceeded 2 occurrences");
    assert.deepEqual(yield* sql`SELECT occurred_at FROM exodus_observation_events`, [
      { occurred_at: fourthDue },
    ]);

    yield* TestClock.setTime(Date.parse(fifthDue));
    yield* runner.runDueWork();
    assert.include(yield* readCursorInTx(sub.subscriptionId), {
      coverageMode: "full_catchup",
      gapReason: null,
      coveredFromAt: fifthDue,
      coveredThroughAt: fifthDue,
    });
    assert.deepEqual(
      yield* sql`
      SELECT coverage_mode, gap_reason FROM exodus_observation_coverage_intervals
      WHERE subscription_id = ${sub.subscriptionId} ORDER BY cursor_version
    `,
      [
        { coverage_mode: "history_gap", gap_reason: gap?.gapReason },
        { coverage_mode: "full_catchup", gap_reason: null },
      ],
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("records the latest known occurrence in snapshot-only recovery", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sub = yield* createSubscriptionInTx(subscription("snapshot"));
    yield* TestClock.setTime(Date.parse(fourthDue) + 15_000);
    yield* makeScheduledObservation({ catchup: "latest_snapshot" }).runDueWork();
    assert.include(yield* readCursorInTx(sub.subscriptionId), {
      coverageMode: "latest_snapshot",
      gapReason: null,
      coveredFromAt: fourthDue,
      coveredThroughAt: fourthDue,
    });
    assert.deepEqual(yield* sql`SELECT occurred_at FROM exodus_observation_events`, [
      { occurred_at: fourthDue },
    ]);
    assert.deepEqual(yield* sql`SELECT next_due_at FROM exodus_observation_subscriptions`, [
      { next_due_at: fifthDue },
    ]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("retains the history gap after a later snapshot advances the cursor", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sub = yield* createSubscriptionInTx(subscription("coverage-history"));
    const gap = yield* upsertCursorInTx({
      subscriptionId: sub.subscriptionId,
      expectedSubscriptionVersion: sub.version,
      expectedVersion: null,
      cursorValue: firstDue,
      coverageMode: "history_gap",
      coveredFromAt: firstDue,
      coveredThroughAt: firstDue,
      gapReason: "Source history was unavailable",
      lastSyncAt: firstDue,
    });
    yield* upsertCursorInTx({
      subscriptionId: sub.subscriptionId,
      expectedSubscriptionVersion: sub.version,
      expectedVersion: gap.version,
      cursorValue: secondDue,
      coverageMode: "latest_snapshot",
      coveredFromAt: secondDue,
      coveredThroughAt: secondDue,
      gapReason: null,
      lastSyncAt: secondDue,
    });
    assert.deepEqual(
      yield* sql`
      SELECT cursor_version, coverage_mode FROM exodus_observation_coverage_intervals
      WHERE subscription_id = ${sub.subscriptionId} ORDER BY cursor_version
    `,
      [
        { cursor_version: 1, coverage_mode: "history_gap" },
        { cursor_version: 2, coverage_mode: "latest_snapshot" },
      ],
    );
    assert.lengthOf(
      yield* sql`
      SELECT event_id FROM exodus_domain_events
      WHERE aggregate_kind = 'exodus_observation'
        AND json_extract(payload_json, '$.entity.entity') = 'coverage_interval'
    `,
      2,
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("rebuilds an idle due hint from SQLite and invalidates it after an earlier write", () =>
  Effect.gen(function* () {
    const { queries, trace } = traceSqlRouting();
    yield* createSubscriptionInTx(subscription("later", { nextDueAt: fifthDue }));
    yield* TestClock.setTime(Date.parse(firstDue));
    const runner = makeScheduledObservation();
    yield* trace(runner.runDueWork());
    assert.isTrue(queries.some(({ query }) => query.includes("MIN(next_due_at)")));
    queries.length = 0;
    yield* trace(runner.runDueWork());
    assert.deepEqual(queries, []);

    const oneTime = yield* createSubscriptionInTx(
      subscription("one-time", {
        schedule: { type: "once", runAt: firstDue },
      }),
    );
    yield* runner.invalidate;
    yield* runner.runDueWork();
    assert.equal((yield* readCursorInTx(oneTime.subscriptionId))?.cursorValue, firstDue);
    assert.deepEqual(yield* listDueSubscriptionsInTx(firstDue, { limit: 5 }), []);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("sweeps a Bot-private schedule when due", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const sub = yield* createSubscriptionInTx(
      subscription("private-schedule", {
        sourceKind: "builtin.schedule",
        targetKey: "schedule:private-check",
        ownerKind: "bot_private",
        ownerId: mainCaller.botId,
        exclusiveBotId: mainCaller.botId,
        nextDueAt: secondDue,
      }),
    );
    const runner = makeScheduledObservation();
    yield* TestClock.setTime(Date.parse(firstDue));
    yield* runner.runDueWork();
    assert.isUndefined(yield* readCursorInTx(sub.subscriptionId));
    yield* TestClock.setTime(Date.parse(secondDue));
    yield* runner.runDueWork();
    assert.equal((yield* readCursorInTx(sub.subscriptionId))?.cursorValue, secondDue);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const projectOwner = { ownerKind: "project", ownerId: projectB, projectId: projectB } as const;

it.effect("drops deleted project schedules from due work, wake hints and pending advances", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedObservationProject(projectB);
    const sub = yield* createSubscriptionInTx(
      subscription("project-clock", { ...projectOwner, sourceKind: "builtin.schedule" }),
    );
    const runner = makeScheduledObservation();
    yield* TestClock.setTime(Date.parse(firstDue));
    yield* runner.runDueWork();
    assert.equal((yield* readCursorInTx(sub.subscriptionId))?.cursorValue, firstDue);
    const [pending] = yield* listDueSubscriptionsInTx(secondDue, { limit: 1 });
    assert.isDefined(pending);
    assert.equal(yield* nextBotlessScheduleDueAt(), secondDue);
    yield* sql`UPDATE exodus_projects SET deleted_at = ${secondDue} WHERE project_id = ${projectB}`;
    yield* TestClock.setTime(Date.parse(secondDue));
    yield* runner.runDueWork();
    assert.equal((yield* readCursorInTx(sub.subscriptionId))?.cursorValue, firstDue);
    assert.isNull(yield* nextBotlessScheduleDueAt());
    assert.deepEqual(yield* listDueSubscriptionsInTx(secondDue, { limit: 1 }), []);
    const conflict = yield* Effect.flip(
      advanceScheduledSubscriptionInTx(pending, thirdDue, secondDue),
    );
    assert.equal(conflict._tag, "ObservationWriteConflict");
    assert.equal((yield* readSubscriptionInTx(sub.subscriptionId))?.nextDueAt, secondDue);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

const webhookInput = {
  hookId: "issue-events",
  token: "independent-webhook-capability-token",
  deliveryId: "relay:accepted",
  now: secondDue,
  relayReceivedAt: firstDue,
  rawBody: new TextEncoder().encode("{}"),
  request: {
    method: "POST",
    path: "/api/hooks/issue-events",
    query: "",
    headers: { "content-type": "application/json" },
    bodyText: "{}",
  },
} as const;

const seedWebhook = Effect.fn("ObservationFixture.seedWebhook")(function* (
  hookId: string = webhookInput.hookId,
  owner?: typeof projectOwner,
) {
  const config = { hookId };
  return yield* createSubscriptionInTx(
    subscription(`first-class-webhook:${hookId}`, {
      ...owner,
      sourceKind: "builtin.webhook",
      targetKey: webhookSourceDefinition.normalizeTarget(config),
      filterDigest: webhookSourceDefinition.normalizeFilter(config),
      credentialScopeKey: yield* webhookCredentialScopeKey(webhookInput.token),
      schedule: null,
      nextDueAt: null,
    }),
  );
});
const webhookLayer = Layer.mergeAll(
  SqlitePersistence.layerMemory,
  NodeCrypto.layer,
  layerWebhookObservationConnector,
);
const workflowAccountingLayer = WorkflowStore.layer.pipe(Layer.provideMerge(memoryLedger));

it.effect(
  "stops accepting deliveries for a deleted project before charging webhook admission",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedObservationProject(projectB);
      const sub = yield* seedWebhook(webhookInput.hookId, projectOwner);
      assert.equal(yield* recordWebhookObservation(webhookInput), "accepted");
      yield* sql`UPDATE exodus_projects SET deleted_at = ${thirdDue} WHERE project_id = ${projectB}`;
      const outcome = yield* recordWebhookObservation({
        ...webhookInput,
        now: fourthDue,
        deliveryId: "relay:after-delete",
        admit: Effect.succeed(false),
      });
      assert.equal(outcome, "not_found");
      assert.equal(
        (yield* readCursorInTx(sub.subscriptionId))?.cursorValue,
        webhookInput.deliveryId,
      );
    }).pipe(Effect.provide(webhookLayer)),
);

it.effect("rate limits first-class webhook facts per hook before committing to SQLite", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const startupAt = yield* DateTime.now;
    const rateWindows = new Map<string, Array<number>>();
    const admitHook = (hookId: string) => (nowMs: number) =>
      Effect.sync(() => {
        const recent = (rateWindows.get(hookId) ?? []).filter((at) => nowMs - at < 60_000);
        if (recent.length >= 60) {
          rateWindows.set(hookId, recent);
          return false;
        }
        rateWindows.set(hookId, [...recent, nowMs]);
        return true;
      });
    const first = yield* seedWebhook();
    const secondHookId = "other-issue-events";
    const second = yield* seedWebhook(secondHookId);
    const send = (relayDeliveryId: string, hookId: string = webhookInput.hookId) =>
      ingestFirstClassWebhook(
        {
          ...webhookInput.request,
          hookId,
          token: webhookInput.token,
          body: webhookInput.rawBody,
          relayDeliveryId,
        },
        startupAt,
        admitHook(hookId),
      ).pipe(Effect.map(({ result }) => result));
    for (let delivery = 0; delivery < 60; delivery++) {
      const result = yield* send(`accepted-${delivery}`);
      assert.equal(result._tag === "accepted" && result.outcome, "accepted");
    }
    assert.deepEqual(yield* send("excess"), { _tag: "rate_limited", outcome: "rate_limited" });
    assert.equal((yield* send("different-hook", secondHookId))._tag, "accepted");
    const factCount = (id: ObservationSubscriptionId) => sql<{ count: number }>`
      SELECT count(*) AS count FROM exodus_observation_events WHERE subscription_id = ${id}
    `;
    assert.deepEqual(yield* factCount(first.subscriptionId), [{ count: 60 }]);
    assert.deepEqual(yield* factCount(second.subscriptionId), [{ count: 1 }]);
    assert.equal(
      (yield* readCursorInTx(first.subscriptionId))?.cursorValue,
      "delivery:relay:accepted-59",
    );

    yield* TestClock.adjust("61 seconds");
    assert.equal((yield* send("excess"))._tag, "accepted");
    assert.deepEqual(yield* factCount(first.subscriptionId), [{ count: 61 }]);
  }).pipe(Effect.provide(webhookLayer)),
);

const workflowPollSubscriptionId = ObservationSubscriptionId.make(
  JSON.stringify([JSON.stringify(["coverage", "issues", "poll"]), projectB]),
);

it.effect("keeps original gap bounds on empty and duplicate workflow polls", () =>
  Effect.gen(function* () {
    yield* seedObservationProject(projectB);
    const store = yield* WorkflowStore.WorkflowStore;
    const accounting = yield* makeTriggerAccounting(store, new Map());
    const truth = yield* ObservationTruthQuery;
    const trigger = {
      kind: "issues",
      id: "poll",
      project: projectB,
    } as const;
    const coverage = {
      watermarkAt: thirdDue,
      coverageMode: "history_gap",
      coveredFromAt: secondDue,
      coveredToAt: thirdDue,
      gapReason: "History expired",
      gapFromAt: createdAt,
      gapToAt: firstDue,
      updatedAt: thirdDue,
      observedCount: 0,
    } as const;
    const id = workflowPollSubscriptionId;
    yield* accounting.record("coverage", trigger, coverage);
    const empty = yield* truth.readCoverage(id);
    assert.deepEqual(empty.cursor?.historyGap, {
      reason: coverage.gapReason,
      gapFromAt: createdAt,
      gapThroughAt: firstDue,
      detectedAt: thirdDue,
    });
    const occurrence = { key: "seen-once", occurredAt: thirdDue, title: "Seen once", payload: {} };
    const admission = yield* accounting.record(
      "coverage",
      trigger,
      {
        ...coverage,
        watermarkAt: fourthDue,
        coveredToAt: fourthDue,
        updatedAt: fourthDue,
        observedCount: 1,
      },
      occurrence,
    );
    yield* accounting.record(
      "coverage",
      trigger,
      {
        ...coverage,
        watermarkAt: fifthDue,
        coveredFromAt: fourthDue,
        coveredToAt: fifthDue,
        gapFromAt: firstDue,
        gapToAt: secondDue,
        updatedAt: fifthDue,
        observedCount: 1,
      },
      occurrence,
    );
    const duplicate = yield* truth.readTruthSnapshot({ subscriptionId: id });
    assert.lengthOf(duplicate.recentFacts, 1);
    assert.deepEqual(duplicate.cursor?.historyGap, {
      reason: coverage.gapReason,
      gapFromAt: firstDue,
      gapThroughAt: secondDue,
      detectedAt: fifthDue,
    });
    assert.deepInclude(duplicate.coverage.intervals.at(-1), {
      coveredFromAt: fourthDue,
      coveredThroughAt: fifthDue,
      historyGap: duplicate.cursor?.historyGap ?? null,
    });
    if (!admission) return assert.fail("Active subscription should admit a trigger");
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(admission.checkInTx);
    const subscription = yield* readSubscriptionInTx(id);
    if (!subscription) return assert.fail("Missing trigger subscription");
    yield* sql.withTransaction(
      updateSubscriptionStatusInTx({
        ...subscription,
        status: "paused",
        expectedVersion: subscription.version,
        updatedAt: fifthDue,
      }),
    );
    const denied = yield* sql.withTransaction(admission.checkInTx).pipe(Effect.result);
    assert.equal(denied._tag, "Failure");
  }).pipe(Effect.provide(workflowAccountingLayer)),
);

it.effect(
  "invalidates workflow admission and empty poll coverage when the project is deleted",
  () =>
    Effect.gen(function* () {
      yield* seedObservationProject(projectB);
      const sql = yield* SqlClient.SqlClient;
      const accounting = yield* makeTriggerAccounting(
        yield* WorkflowStore.WorkflowStore,
        new Map(),
      );
      const trigger = { kind: "issues", id: "poll", project: projectB } as const;
      const poll = (at: string) =>
        accounting.record("coverage", trigger, initialOpenedCursorCoverage(at));
      const admission = yield* poll(firstDue);
      if (!admission) return assert.fail("Expected an active project");
      yield* sql`UPDATE exodus_projects SET deleted_at = ${secondDue} WHERE project_id = ${projectB}`;
      assert.isFalse(yield* poll(thirdDue));
      assert.equal((yield* readCursorInTx(workflowPollSubscriptionId))?.version, 1);
      assert.equal(
        (yield* sql.withTransaction(admission.checkInTx).pipe(Effect.result))._tag,
        "Failure",
      );
    }).pipe(Effect.provide(workflowAccountingLayer)),
);

it.effect("fails closed when committing trigger coverage without an observation fact sink", () =>
  Effect.gen(function* () {
    yield* seedObservationProject(projectB);
    const store = yield* WorkflowStore.WorkflowStore;
    const accounting = yield* makeTriggerAccounting(store, new Map());
    const error = yield* accounting
      .record(
        "coverage",
        {
          kind: "issues",
          id: "poll",
          project: projectB,
        },
        {
          watermarkAt: thirdDue,
          coverageMode: "history_gap",
          coveredFromAt: secondDue,
          coveredToAt: thirdDue,
          gapReason: "History expired",
          gapFromAt: createdAt,
          gapToAt: firstDue,
          updatedAt: thirdDue,
          observedCount: 0,
        },
      )
      .pipe(Effect.flip);
    assert.equal(error._tag, "WorkflowInputError");
    if (error._tag !== "WorkflowInputError") return assert.fail("Expected a workflow input error.");
    assert.include(error.problem, "Observation fact sink is not available.");
  }).pipe(
    Effect.provide(WorkflowStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory))),
  ),
);

it.effect("admits an active webhook directly through the fact sink without a scheduled task", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sub = yield* seedWebhook();
    assert.deepEqual(
      yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'scheduled_task%'`,
      [],
    );
    assert.equal(
      yield* recordWebhookObservation({
        ...webhookInput,
        token: "a-different-webhook-capability-token",
      }),
      "not_found",
    );
    assert.isUndefined(yield* readCursorInTx(sub.subscriptionId));
    assert.equal(yield* recordWebhookObservation(webhookInput), "accepted");
    assert.equal(yield* recordWebhookObservation(webhookInput), "duplicate");
    assert.equal((yield* readCursorInTx(sub.subscriptionId))?.cursorValue, webhookInput.deliveryId);
    assert.deepEqual(
      yield* sql`SELECT subscription_id, channel FROM exodus_observation_deliveries`,
      [{ subscription_id: sub.subscriptionId, channel: "notification_view" }],
    );
  }).pipe(Effect.provide(webhookLayer)),
);

it.effect(
  "preserves the admitted webhook fact and checkpoint when Automation consumption fails",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sub = yield* seedWebhook();
      let transactionDepth: number | undefined;
      const brokenFeed = ObservationChangeFeed.of({
        readAfter: () =>
          Effect.gen(function* () {
            const transaction = yield* Effect.serviceOption(sql.transactionService);
            transactionDepth = Option.getOrUndefined(transaction)?.[1];
            return yield* Effect.fail({ _tag: "internal_fault" } as const);
          }),
        subscribe: () => Stream.empty,
      });
      const outcome = yield* sql
        .withTransaction(recordWebhookObservation(webhookInput))
        .pipe(Effect.provideService(ObservationChangeFeed, brokenFeed));
      assert.equal(outcome, "accepted");
      assert.equal(transactionDepth, 0);
      assert.equal(
        (yield* readCursorInTx(sub.subscriptionId))?.cursorValue,
        webhookInput.deliveryId,
      );
      assert.deepEqual(yield* sql`SELECT subscription_id FROM exodus_observation_events`, [
        { subscription_id: sub.subscriptionId },
      ]);
    }).pipe(Effect.provide(webhookLayer)),
);

it.effect("publishes once per dedupe key and rolls back the source when the cursor is stale", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sub = yield* createSubscriptionInTx(
      subscription("webhook", { sourceKind: "webhook", schedule: null, nextDueAt: null }),
    );
    const input = fact(sub, "webhook-id");
    const recorded = yield* recordObservationFactInTx(input);
    const repeated = yield* recordObservationFactInTx({
      ...input,
      payload: { state: "ignored replay" },
    });
    assert.deepEqual(repeated, { kind: "duplicate", event: recorded.event });
    assert.isFalse(
      yield* recordDeliveryInTx({
        deliveryId: ObservationDeliveryId.make("duplicate-notification"),
        subscriptionId: sub.subscriptionId,
        ruleId: null,
        ruleVersion: null,
        grantId: null,
        grantRevision: null,
        sealedAction: null,
        timingGeneration: null,
        dueMonoMs: null,
        claimGeneration: null,
        claimedMonoMs: null,
        channel: "notification_view",
        coalesceKey: recorded.event.eventId,
        eventIds: [recorded.event.eventId],
        sourceRefs: [recorded.event.sourceRef],
        status: "delivered",
        executionRef: null,
        reason: null,
        createdAt,
        updatedAt: firstDue,
      }),
    );
    const rejected = yield* Effect.flip(
      recordObservationFactInTx(fact(sub, "new-event-with-stale-cursor")),
    );
    assert.equal(rejected._tag, "ObservationWriteConflict");
    assert.deepEqual(yield* sql`SELECT source_id FROM exodus_source_refs`, [
      { source_id: recorded.event.sourceRef.sourceId },
    ]);
    assert.deepEqual(yield* sql`SELECT dedupe_key FROM exodus_observation_events`, [
      { dedupe_key: input.dedupeKey },
    ]);
    assert.deepEqual(yield* sql`SELECT coalesce_key FROM exodus_observation_deliveries`, [
      { coalesce_key: recorded.event.eventId },
    ]);
    assert.equal((yield* readCursorInTx(sub.subscriptionId))?.version, 1);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("batches distinct sources and ordered projection changes while ignoring duplicates", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sub = yield* createSubscriptionInTx(
      subscription("batch", {
        ownerKind: "project",
        ownerId: projectB,
        projectId: projectB,
      }),
    );
    const first = fact(sub, "first");
    const second = fact(sub, "second");
    const [one, replay, two] = yield* recordObservationFactsInTx([
      first,
      { ...first, payload: { ignored: true } },
      { ...second, cursor: { ...second.cursor, expectedVersion: EntityVersion.make(1) } },
    ]);
    assert.equal(one?.kind, "recorded");
    if (one?.kind !== "recorded")
      return yield* Effect.die("Expected the first fact to be recorded");
    assert.deepEqual(replay, { kind: "duplicate", event: one.event });
    assert.equal(two?.kind, "recorded");
    assert.notEqual(one?.event.sourceRef.sourceId, two?.event.sourceRef.sourceId);
    assert.deepEqual(
      yield* sql`
      SELECT source.owner_kind, source.owner_id, event.dedupe_key
      FROM exodus_observation_events AS event
      JOIN exodus_source_refs AS source ON source.source_id = event.source_id
      ORDER BY event.dedupe_key
    `,
      ["first", "second"].map((dedupe_key) => ({
        owner_kind: "project",
        owner_id: projectB,
        dedupe_key,
      })),
    );
    assert.deepEqual(
      yield* sql`
      SELECT cursor_version FROM exodus_observation_coverage_intervals ORDER BY cursor_version
    `,
      [{ cursor_version: 1 }, { cursor_version: 2 }],
    );
    assert.deepEqual(
      yield* sql`
      SELECT json_extract(payload_json, '$.entity.value.dedupeKey') AS dedupe_key
      FROM exodus_domain_events WHERE json_extract(payload_json, '$.entity.entity') = 'event'
      ORDER BY stream_version
    `,
      [{ dedupe_key: "first" }, { dedupe_key: "second" }],
    );
    const third = fact(sub, "third");
    yield* recordObservationFactsInTx([
      { ...third, cursor: { ...third.cursor, expectedVersion: EntityVersion.make(2) } },
      fact(sub, "stale"),
    ]).pipe(Effect.flip);
    assert.equal((yield* readCursorInTx(sub.subscriptionId))?.version, 2);
    assert.lengthOf(yield* sql`SELECT source_id FROM exodus_source_refs`, 2);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("authorizes every observation body page and gives correlations no read authority", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedMainBot();
    yield* seedOtherBot();
    yield* seedRoomMember();
    yield* grantProject("grant-current-project");
    const personal = yield* createSubscriptionInTx(subscription("personal"));
    const project = yield* createSubscriptionInTx(
      subscription("project", {
        ownerKind: "project",
        ownerId: projectB,
        projectId: projectB,
      }),
    );
    const { event: privateEvent } = yield* recordObservationFactInTx(fact(personal, "private"));
    const { event: projectEvent } = yield* recordObservationFactInTx(fact(project, "project"));
    const correlation = {
      correlationId: ObservationCorrelationId.make("room-link"),
      eventId: projectEvent.eventId,
      targetKind: "room",
      targetId: roomId,
      createdAt,
    } as const;
    assert.isTrue(yield* recordCorrelationInTx(correlation));
    assert.isFalse(
      yield* recordCorrelationInTx({
        ...correlation,
        correlationId: ObservationCorrelationId.make("replay"),
      }),
    );
    yield* recordCorrelationInTx({
      ...correlation,
      correlationId: ObservationCorrelationId.make("private-conversation-link"),
      eventId: privateEvent.eventId,
      targetKind: "conversation",
      targetId: mainCaller.conversationId,
    });
    yield* recordCorrelationInTx({
      ...correlation,
      correlationId: ObservationCorrelationId.make("project-conversation-link"),
      targetKind: "conversation",
      targetId: otherCaller.conversationId,
    });

    const main = yield* openSourceReader({
      caller: mainCaller,
      readBodyPage: (source, range) =>
        readObservationEventBody(source, range).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
        ),
    });
    const room = yield* openObservationSourceReader(roomCaller);
    const other = yield* openObservationSourceReader(otherCaller);
    const request = (event: typeof privateEvent) => ({
      sourceRef: event.sourceRef.sourceId,
      revision: event.sourceRef.revision,
      cursor: null,
      limit: 16,
    });
    for (const reader of [main, room, other]) {
      assert.deepEqual(yield* reader.read(request(privateEvent)), { kind: "unauthorized" });
      assert.deepEqual(yield* reader.read(request(projectEvent)), { kind: "unauthorized" });
    }
    yield* grantProject("grant-source-project", { projectId: projectB });
    const first = yield* main.read(request(projectEvent));
    if (first.kind !== "page" || first.nextCursor === null)
      return yield* Effect.die("Expected a paged body");
    const second = yield* main.read({ ...request(projectEvent), cursor: first.nextCursor });
    if (second.kind !== "page") return yield* Effect.die("Expected the second page");
    assert.deepEqual(JSON.parse(first.text + second.text), projectEvent.payload);
    assert.deepEqual(first.metadata, {
      resourceKind: "event",
      mimeType: "application/json",
      byteSize: Buffer.byteLength(JSON.stringify(projectEvent.payload)),
      location: { kind: "inline_data" },
    });
    assert.deepEqual(yield* other.read(request(projectEvent)), { kind: "unauthorized" });
    yield* revokeProject("revoke-source-project", { projectId: projectB });
    assert.deepEqual(yield* main.read({ ...request(projectEvent), cursor: first.nextCursor }), {
      kind: "unauthorized",
    });
  }).pipe(Effect.provide(authorizationLayer)),
);

it.effect("scans tied due keys and keeps shared reads isolated by credential scope", () =>
  Effect.gen(function* () {
    const a = yield* createSubscriptionInTx(subscription("a"));
    yield* createSubscriptionInTx(
      subscription("b", { credentialScopeKey: "user:other-credential" }),
    );
    yield* createSubscriptionInTx(subscription("c"));
    const paused = yield* createSubscriptionInTx(subscription("paused"));
    const updatedAt = secondDue;
    assert.equal(
      yield* updateSubscriptionStatusInTx({
        ...paused,
        status: "paused",
        expectedVersion: paused.version,
        updatedAt,
      }),
      2,
    );
    const stale = yield* Effect.flip(
      upsertCursorInTx({
        ...fact(paused, "stale").cursor,
        subscriptionId: paused.subscriptionId,
        expectedSubscriptionVersion: paused.version,
      }),
    );
    assert.equal(stale._tag, "ObservationWriteConflict");
    assert.isUndefined(
      yield* updateSubscriptionStatusInTx({
        ...paused,
        status: "active",
        expectedVersion: EntityVersion.make(1),
        updatedAt,
      }),
    );
    const first = yield* listDueSubscriptionsInTx(secondDue, { limit: 2 });
    const ids = (rows: ReadonlyArray<ObservationSubscription>) =>
      rows.map((row) => row.subscriptionId);
    assert.deepEqual(ids(first), ["a", "b"]);
    assert.deepEqual(
      ids(yield* listDueSubscriptionsInTx(secondDue, { limit: 2, after: first[1]! })),
      ["c"],
    );
    assert.deepEqual(ids(yield* findSharedSubscriptionsInTx(a)), ["a", "c"]);
    assert.deepEqual(
      ids(
        yield* findSharedSubscriptionsInTx({ ...a, credentialScopeKey: "user:other-credential" }),
      ),
      ["b"],
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
