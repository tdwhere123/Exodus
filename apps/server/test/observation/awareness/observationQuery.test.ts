import { assert, expect, it } from "@effect/vitest";
import {
  EventId,
  ProjectId,
  AutomationGrantId,
  BotId,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationRuleId,
  ObservationSubscriptionId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { AutomationGrant, SourceDisclosureGrant } from "@exodus/contracts/automation";
import {
  ObservationCoverageInterval,
  ObservationCursor,
  ObservationDelivery,
  ObservationEvent,
  ObservationRule,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION } from "../../../src/execution/engine/projection/ProjectionStore.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  EVENT_LOG_PRUNED_THROUGH,
  OrchestrationEventStore,
  layer as orchestrationEventStoreLayer,
} from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ObservationQuery from "../../../src/observation/awareness/observationQuery.ts";
import { partitionSnapshotStreamItems } from "../../../src/observation/awareness/observationProjectionStream.ts";
import {
  applyObservationProjectionStreamItem,
  coverageIntervalKey,
  emptyObservationProjectionState,
  foldObservationProjectionStream,
} from "../../../../../packages/client-runtime/src/observation/truth/state.ts";

const t0 = "2026-11-26T00:00:00.000Z";
const t1 = "2026-11-26T00:01:00.000Z";
const t2 = "2026-11-26T00:02:00.000Z";
const botA = BotId.make("bot:obs-a");
const botB = BotId.make("bot:obs-b");
const projectA = ProjectId.make("project:obs-a");
const subProject = ObservationSubscriptionId.make("sub:obs-project");
const subPrivate = ObservationSubscriptionId.make("sub:obs-user-private");
const subBotB = ObservationSubscriptionId.make("sub:obs-bot-b");
const ruleA = ObservationRuleId.make("rule:obs-a");
const ruleB = ObservationRuleId.make("rule:obs-b");
const grantA = AutomationGrantId.make("grant:obs-a");
const disclosureA = SourceDisclosureId.make("disc:obs-a");
const sourceA = SourceId.make("src:obs-a");
const sourcePrivate = SourceId.make("src:obs-private");
const reqSeed = RequestId.make("req:obs-seed");

const decodeSub = Schema.decodeUnknownSync(ObservationSubscription);
const decodeCursor = Schema.decodeUnknownSync(ObservationCursor);
const decodeInterval = Schema.decodeUnknownSync(ObservationCoverageInterval);
const decodeRule = Schema.decodeUnknownSync(ObservationRule);
const decodeDelivery = Schema.decodeUnknownSync(ObservationDelivery);
const decodeGrant = Schema.decodeUnknownSync(AutomationGrant);
const decodeDisclosure = Schema.decodeUnknownSync(SourceDisclosureGrant);
const decodeEvent = Schema.decodeUnknownSync(ObservationEvent);

const testLayer = ObservationQuery.layer.pipe(
  Layer.provideMerge(orchestrationEventStoreLayer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const insertBaseFixtures = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      (${botA}, 'ObsA', 'sage', 'active', 1, 1, ${t0}, ${t0}),
      (${botB}, 'ObsB', 'blue', 'active', 0, 1, ${t0}, ${t0})
  `;
  yield* sql`
    INSERT INTO exodus_command_receipts (
      request_id, receipt_id, command, request_digest, payload_hash,
      outcome_json, attempt_id, native_commands_json, created_at
    ) VALUES (
      ${reqSeed}, ${`rec:${reqSeed}`}, 'automation.grant.create', 'd1', 'p1',
      '{"kind":"success","value":{}}', NULL, '[]', ${t0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (
      bot_id, project_id, status, revision, created_at, updated_at
    ) VALUES (${botA}, ${projectA}, 'active', 1, ${t0}, ${t0})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at, metadata_json
    ) VALUES
      (${sourceA}, 'project', ${projectA}, 'environment_event', ${subProject}, 'evt-pr-1',
       'system', NULL, 1, 'digest-1', 'committed', ${t0}, NULL, NULL),
      (${sourcePrivate}, 'user_private', 'user', 'environment_event', ${subPrivate}, 'evt-priv-1',
       'system', NULL, 1, 'digest-priv-1', 'committed', ${t0}, NULL, NULL)
  `;

  const action = {
    schemaVersion: 1 as const,
    executorKind: "bot_worker" as const,
    subject: "Inspect PR change",
    params: { mode: "summary" },
    toolIds: [],
    audience: { kind: "project" as const, projectId: projectA },
  };
  yield* sql`
    INSERT INTO exodus_automation_grants (
      grant_id, bot_id, project_id, ceiling_json, revision, revoked_at, command_request_id, created_at, updated_at
    ) VALUES (
      ${grantA}, ${botA}, ${projectA},
      ${JSON.stringify({
        schemaVersion: 1,
        sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
        triggers: ["pull_request"],
        allowedActions: [
          {
            schemaVersion: 1,
            executorKind: "bot_worker",
            toolIds: [],
            audience: { kind: "project", projectId: projectA },
          },
        ],
        allowedToolIds: [],
        runtimeCeiling: { maxRuntimeMode: "approval-required", allowNetwork: false },
        allowedAudiences: [{ kind: "project", projectId: projectA }],
        minIntervalMs: 0,
        quotaWindowMs: 60_000,
        maxRunsPerWindow: 5,
        maxCostUnitsPerWindow: null,
        maxConcurrency: 1,
        maxDepth: 1,
        maxFanOut: 1,
        allowWebhook: false,
        allowOfflineCatchup: false,
      })},
      1, NULL, ${reqSeed}, ${t0}, ${t0}
    )
  `;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at,
      status, version, created_at, updated_at
    ) VALUES
      (${subProject}, 'pull_request', 'repo/pr#1', 'cred:a', 'digest:a', 'project', ${projectA}, ${projectA}, NULL, NULL, NULL, 'active', 1, ${t0}, ${t0}),
      (${subPrivate}, 'webhook', 'hook:private-inbox', 'user:priv', 'digest:priv', 'user_private', 'user', NULL, NULL, NULL, NULL, 'active', 1, ${t0}, ${t0}),
      (${subBotB}, 'webhook', 'hook:bot-b', 'cred:b', 'digest:b', 'bot_private', ${botB}, NULL, ${botB}, NULL, NULL, 'active', 1, ${t0}, ${t0})
  `;
  yield* sql`
    INSERT INTO exodus_observation_cursors (
      subscription_id, cursor_value, coverage_mode, covered_from_at, covered_through_at, gap_reason, last_sync_at, version
    ) VALUES (${subProject}, 'c1', 'latest_snapshot', ${t1}, ${t1}, NULL, ${t1}, 1)
  `;
  yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode, covered_from_at, covered_through_at, gap_reason, created_at
    ) VALUES (${subProject}, 1, 0, 'history_gap', NULL, NULL, 'initial offline window', ${t0})
  `;
  yield* sql`
    INSERT INTO exodus_observation_rules (
      rule_id, subscription_id, executor_kind, responsible_bot_id, target_project_id,
      workflow_name, creator_kind, grant_id, grant_revision, action_json, pending_proposal_json,
      resume_after_sequence, coalesce_window_ms, offline_catchup_enabled, max_wakes_per_window,
      quota_window_ms, status, version, created_at, updated_at
    ) VALUES
      (${ruleA}, ${subProject}, 'bot_worker', ${botA}, ${projectA}, NULL, 'user', ${grantA}, 1,
       ${JSON.stringify(action)}, NULL, NULL, 0, 0, 5, 60_000, 'paused', 1, ${t0}, ${t0}),
      (${ruleB}, ${subBotB}, 'bot_worker', ${botB}, NULL, NULL, 'user', NULL, NULL,
       ${JSON.stringify({ ...action, audience: { kind: "bot_private", botId: botB } })}, NULL, NULL, 0, 0, 5, 60_000, 'active', 1, ${t0}, ${t0})
  `;
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at, received_at,
      relay_received_at, summary_title, payload_json, created_at
    ) VALUES
      ('obs-evt-pr', ${subProject}, 'pr:1', ${sourceA}, 1, ${t1}, ${t1}, NULL, 'PR opened public title', '{"pr":1}', ${t1}),
      ('obs-evt-priv', ${subPrivate}, 'priv:1', ${sourcePrivate}, 1, ${t1}, ${t1}, NULL, 'SENSITIVE_SECRET_SUBJECT', '{"secret":"PRIVATE_TOKEN"}', ${t1})
  `;
  yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
      coalesce_key, event_ids_json, source_refs_json, sealed_action_json, timing_generation,
      due_mono_ms, claim_generation, claimed_mono_ms, status, execution_ref, reason, created_at, updated_at
    ) VALUES
      ('obs-del-ruleless-pr', ${subProject}, NULL, NULL, 'notification_view', NULL, NULL,
       'pr-view-1', '["obs-evt-pr"]', ${JSON.stringify([{ sourceId: sourceA, revision: 1 }])},
       NULL, NULL, NULL, NULL, NULL, 'delivered', NULL, NULL, ${t1}, ${t1}),
      ('obs-del-paused-exec', ${subProject}, ${ruleA}, 1, 'worker_execution', ${grantA}, 1,
       'exec-1', '["obs-evt-pr"]', ${JSON.stringify([{ sourceId: sourceA, revision: 1 }])},
       NULL, NULL, NULL, NULL, NULL, 'withheld_rule_paused', NULL, 'Rule paused by user', ${t1}, ${t1})
  `;
});

it.effect(
  "filters Bot shared subscriptions and ruleless PR deliveries while redacting user_private content",
  () =>
    Effect.gen(function* () {
      yield* insertBaseFixtures;
      const query = yield* ObservationQuery.ObservationQuery;

      const full = yield* query.snapshot();
      expect(full.subscriptions?.map((s) => s.subscriptionId)).toEqual([
        subBotB,
        subProject,
        subPrivate,
      ]);
      expect(full.coverageIntervals).toHaveLength(1);
      expect(full.coverageIntervals?.[0]?.coverageMode).toBe("history_gap");
      expect(full.automationGrants?.map((g) => g.grantId)).toEqual([grantA]);

      const privEvt = full.events?.find((e) => e.eventId === "obs-evt-priv");
      expect(privEvt?.summaryTitle).toBe("Private observation event");
      expect(privEvt?.payload).toEqual({ redacted: true, ownerKind: "user_private" });

      const prEvt = full.events?.find((e) => e.eventId === "obs-evt-pr");
      expect(prEvt?.summaryTitle).toBe("PR opened public title");

      const onlyBotA = yield* query.snapshot({ botId: botA });
      expect(onlyBotA.subscriptions?.map((s) => s.subscriptionId)).toEqual([subProject]);
      expect(onlyBotA.rules?.map((r) => r.ruleId)).toEqual([ruleA]);
      expect(onlyBotA.deliveries?.map((d) => d.deliveryId)).toEqual([
        "obs-del-paused-exec",
        "obs-del-ruleless-pr",
      ]);

      const counts = yield* query.summary({ botId: botA });
      expect(counts.deliveriesWithheldRulePaused).toBe(1);
      expect(counts.rulesPaused).toBe(1);
      expect(counts.automationGrantsActive).toBe(1);
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "streams orchestration_events replay deltas, scope-exit removals, cursor resync, and SQL-bounded history",
  () =>
    Effect.gen(function* () {
      yield* insertBaseFixtures;
      const sql = yield* SqlClient.SqlClient;
      const query = yield* ObservationQuery.ObservationQuery;
      const eventStore = yield* OrchestrationEventStore;

      const updatedSub = decodeSub({
        subscriptionId: subProject,
        sourceKind: "pull_request",
        targetKey: "repo/pr#1",
        credentialScopeKey: "cred:a",
        filterDigest: "digest:a",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "revoked",
        version: 2,
        createdAt: t0,
        updatedAt: t2,
      });
      const newInterval = decodeInterval({
        subscriptionId: subProject,
        cursorVersion: 2,
        intervalOrdinal: 1,
        coverageMode: "latest_snapshot",
        coveredFromAt: t1,
        coveredThroughAt: t2,
        gapReason: null,
        createdAt: t2,
      });
      const newCursor = decodeCursor({
        subscriptionId: subProject,
        cursorValue: "c2",
        coverageMode: "latest_snapshot",
        coveredFromAt: t1,
        coveredThroughAt: t2,
        gapReason: null,
        lastSyncAt: t2,
        version: 2,
      });
      const newGrant = decodeGrant({
        grantId: grantA,
        botId: botA,
        projectId: projectA,
        ceiling: {
          schemaVersion: 1,
          sourceSelectors: [{ ownerKind: "project", projectId: projectA }],
          triggers: ["pull_request"],
          allowedActions: [],
          allowedToolIds: [],
          runtimeCeiling: { maxRuntimeMode: "approval-required", allowNetwork: false },
          allowedAudiences: [{ kind: "project", projectId: projectA }],
          minIntervalMs: 0,
          quotaWindowMs: 60_000,
          maxRunsPerWindow: 5,
          maxCostUnitsPerWindow: null,
          maxConcurrency: 1,
          maxDepth: 1,
          maxFanOut: 1,
          allowWebhook: false,
          allowOfflineCatchup: false,
        },
        revision: 2,
        revokedAt: t2,
        commandRequestId: reqSeed,
        createdAt: t0,
        updatedAt: t2,
      });
      const newRule = decodeRule({
        ruleId: ruleA,
        subscriptionId: subProject,
        executorKind: "bot_worker",
        responsibleBotId: botA,
        targetProjectId: projectA,
        workflowName: null,
        creatorKind: "user",
        grantId: grantA,
        grantRevision: 1,
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect PR",
          params: {},
          toolIds: [],
          audience: { kind: "project", projectId: projectA },
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 5,
        quotaWindowMs: 60_000,
        status: "paused",
        version: 1,
        createdAt: t0,
        updatedAt: t0,
      });
      const newDelivery = decodeDelivery({
        deliveryId: ObservationDeliveryId.make("obs-del-added"),
        subscriptionId: subProject,
        ruleId: null,
        ruleVersion: null,
        channel: "notification_view",
        grantId: null,
        grantRevision: null,
        coalesceKey: "pr-view-2",
        eventIds: [ObservationEventId.make("obs-evt-pr")],
        sourceRefs: [{ sourceId: sourceA, revision: Revision.make(1) }],
        sealedAction: null,
        timingGeneration: null,
        dueMonoMs: null,
        claimGeneration: null,
        claimedMonoMs: null,
        status: "delivered",
        executionRef: null,
        reason: null,
        createdAt: t2,
        updatedAt: t2,
      });
      const privEventDelta = decodeEvent({
        eventId: ObservationEventId.make("obs-evt-priv-2"),
        subscriptionId: subPrivate,
        dedupeKey: "priv:2",
        sourceRef: { sourceId: sourcePrivate, revision: Revision.make(1) },
        occurredAt: t2,
        receivedAt: t2,
        relayReceivedAt: null,
        summaryTitle: "TOP_SECRET_WEBHOOK_SUBJECT",
        payload: { secret: "SHOULD_NOT_ESCAPE" },
        createdAt: t2,
      });
      const newDisclosure = decodeDisclosure({
        disclosureId: disclosureA,
        targetBotId: botA,
        ruleId: null,
        sourceId: null,
        sourceRevision: null,
        subscriptionId: subPrivate,
        expiresAt: null,
        revokedAt: null,
        revision: Revision.make(1),
        commandRequestId: reqSeed,
        createdAt: t2,
        updatedAt: t2,
      });

      const synced = yield* Deferred.make<void>();
      const fiber = yield* query.subscribeStream().pipe(
        Stream.tap((item) =>
          item.kind === "synchronized" ? Deferred.succeed(synced, undefined) : Effect.void,
        ),
        Stream.take(7),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(synced);

      yield* sql.withTransaction(
        ObservationQuery.appendObservationEventsInTx(sql, [
          {
            eventId: EventId.make("oe-1"),
            requestId: reqSeed,
            occurredAt: t2,
            change: { kind: "upsert", entity: { entity: "cursor", value: newCursor } },
          },
          {
            eventId: EventId.make("oe-2"),
            requestId: reqSeed,
            occurredAt: t2,
            change: {
              kind: "upsert",
              entity: { entity: "coverage_interval", value: newInterval },
            },
          },
          {
            eventId: EventId.make("oe-3"),
            requestId: reqSeed,
            occurredAt: t2,
            change: { kind: "upsert", entity: { entity: "event", value: privEventDelta } },
          },
          {
            eventId: EventId.make("oe-4"),
            requestId: reqSeed,
            occurredAt: t2,
            change: { kind: "upsert", entity: { entity: "automation_grant", value: newGrant } },
          },
          {
            eventId: EventId.make("oe-5"),
            requestId: reqSeed,
            occurredAt: t2,
            change: { kind: "upsert", entity: { entity: "subscription", value: updatedSub } },
          },
        ]),
      );
      yield* eventStore.notifyExodusCommitted;

      const collected = Array.from(yield* Fiber.join(fiber));
      expect(collected[0]?.kind).toBe("snapshot");
      expect(collected[1]?.kind).toBe("synchronized");
      // Cursor upsert, coverage interval upsert, redacted user_private event upsert, revoked grant removal, revoked subscription + cascaded removals
      const itemsAfterSync = collected.slice(2);
      expect(itemsAfterSync[0]).toMatchObject({
        kind: "delta",
        delta: { change: { kind: "upsert", entity: { entity: "cursor" } } },
      });
      const eventDeltaItem = itemsAfterSync.find(
        (item) =>
          item.kind === "delta" &&
          item.delta.change.kind === "upsert" &&
          item.delta.change.entity.entity === "event",
      );
      expect(eventDeltaItem).toBeDefined();
      if (
        eventDeltaItem?.kind === "delta" &&
        eventDeltaItem.delta.change.kind === "upsert" &&
        eventDeltaItem.delta.change.entity.entity === "event"
      ) {
        expect(eventDeltaItem.delta.change.entity.value.summaryTitle).toBe(
          "Private observation event",
        );
        expect(eventDeltaItem.delta.change.entity.value.payload).toEqual({
          redacted: true,
          ownerKind: "user_private",
        });
      }
      const removedGrantItem = itemsAfterSync.find(
        (item) =>
          item.kind === "delta" &&
          item.delta.change.kind === "remove" &&
          item.delta.change.key.entity === "automation_grant",
      );
      expect(removedGrantItem).toBeDefined();

      // Reconnecting from a cursor before revocation still emits remove deltas (not dropped by head seeding)
      const reconnected = Array.from(
        yield* query
          .subscribeStream({
            after: ProjectionCursor.make({
              streamId: ObservationQuery.OBSERVATION_PROJECTION_STREAM_ID,
              sequence: 3,
            }),
          })
          .pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          ),
      );
      expect(
        reconnected.some(
          (item) =>
            item.kind === "delta" &&
            item.delta.change.kind === "remove" &&
            item.delta.change.key.entity === "automation_grant",
        ),
      ).toBe(true);
      expect(
        reconnected.some(
          (item) =>
            item.kind === "delta" &&
            item.delta.change.kind === "remove" &&
            item.delta.change.key.entity === "subscription",
        ),
      ).toBe(true);

      // Resume from expired cursor -> snapshot_required(cursor_expired) and stream_changed
      const wrongStream = Array.from(
        yield* query
          .subscribeStream({
            after: ProjectionCursor.make({ streamId: "wrong-stream", sequence: 0 }),
          })
          .pipe(Stream.take(1), Stream.runCollect),
      );
      expect(wrongStream[0]).toEqual({ kind: "snapshot_required", reason: "stream_changed" });

      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name, schema_version, last_sequence, updated_at
        )
        VALUES (${EVENT_LOG_PRUNED_THROUGH}, ${ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION}, 99, ${t2})
        ON CONFLICT(projection_name) DO UPDATE SET last_sequence = excluded.last_sequence
      `;
      const expired = Array.from(
        yield* query
          .subscribeStream({
            after: ProjectionCursor.make({
              streamId: ObservationQuery.OBSERVATION_PROJECTION_STREAM_ID,
              sequence: 1,
            }),
          })
          .pipe(Stream.take(1), Stream.runCollect),
      );
      expect(expired[0]).toEqual({ kind: "snapshot_required", reason: "cursor_expired" });

      // Keyset paginated history
      const page1 = yield* query.queryHistory({ kind: "events", limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = yield* query.queryHistory({
        kind: "events",
        limit: 1,
        after: page1.nextCursor,
      });
      expect(page2.items).toHaveLength(1);
      if (page1.kind !== "events" || page2.kind !== "events") {
        return yield* Effect.die("Expected event history pages");
      }
      expect(page2.items[0]?.eventId).not.toBe(page1.items[0]?.eventId);
      assert.isTrue(
        newRule.ruleId !== undefined &&
          newDelivery.deliveryId !== undefined &&
          newDisclosure.disclosureId !== undefined,
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "paginates observation snapshot events and deliveries in SQL and chunks large snapshots into snapshotPage frames",
  () =>
    Effect.gen(function* () {
      yield* insertBaseFixtures;
      const sql = yield* SqlClient.SqlClient;
      const query = yield* ObservationQuery.ObservationQuery;

      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at, metadata_json
        ) VALUES
          ('src-obs-zz-1', 'project', ${projectA}, 'environment_event', ${subProject}, 'obs-evt-zz-1',
           'system', NULL, 1, 'digest-zz-1', 'committed', ${t1}, NULL, NULL),
          ('src-obs-zz-2', 'project', ${projectA}, 'environment_event', ${subProject}, 'obs-evt-zz-2',
           'system', NULL, 1, 'digest-zz-2', 'committed', ${t2}, NULL, NULL)
      `;
      yield* sql`
        INSERT INTO exodus_observation_events (
          event_id, subscription_id, dedupe_key, source_id, source_revision,
          occurred_at, received_at, relay_received_at, summary_title, payload_json, created_at
        )
        VALUES
          ('obs-evt-zz-1', ${subProject}, 'd-zz-1', 'src-obs-zz-1', 1, ${t1}, ${t1}, NULL, 'Extra 1', '{}', ${t1}),
          ('obs-evt-zz-2', ${subProject}, 'd-zz-2', 'src-obs-zz-2', 1, ${t2}, ${t2}, NULL, 'Extra 2', '{}', ${t2})
      `;

      const firstPage = yield* query.snapshot({ botId: botA, limit: 1 });
      expect(firstPage.cursor.streamId).toBe(ObservationQuery.OBSERVATION_PROJECTION_STREAM_ID);
      expect(firstPage.events.map((event) => event.eventId)).toEqual(["obs-evt-pr"]);
      expect(firstPage.deliveries.map((delivery) => delivery.deliveryId)).toEqual([
        "obs-del-paused-exec",
      ]);

      const secondPage = yield* query.snapshot({
        botId: botA,
        cursor: firstPage.events[0]!.eventId,
        limit: 1,
      });
      expect(secondPage.events.map((event) => event.eventId)).toEqual(["obs-evt-zz-1"]);

      const deliveryPage2 = yield* query.snapshot({
        botId: botA,
        cursor: firstPage.deliveries[0]!.deliveryId,
        limit: 1,
      });
      expect(deliveryPage2.deliveries.map((delivery) => delivery.deliveryId)).toEqual([
        "obs-del-ruleless-pr",
      ]);

      const pagedFrames = partitionSnapshotStreamItems(yield* query.snapshot({ botId: botA }), 2);
      expect(pagedFrames.length).toBeGreaterThan(1);
      expect(pagedFrames.every((item) => item.kind === "snapshotPage")).toBe(true);
      const snapshotPages = pagedFrames.filter((item) => item.kind === "snapshotPage");
      expect(snapshotPages.map((p) => p.pageIndex)).toEqual(
        snapshotPages.map((_, index) => index),
      );
      expect(snapshotPages.every((p) => p.cursor.sequence === snapshotPages[0]!.cursor.sequence)).toBe(
        true,
      );
      expect(snapshotPages.slice(0, -1).every((p) => !p.isLastPage)).toBe(true);
      expect(snapshotPages.at(-1)?.isLastPage).toBe(true);

      const streamedPages = Array.from(
        yield* query
          .subscribeStream({ botId: botA }, { snapshotPageSize: 2 })
          .pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          ),
      );
      expect(streamedPages.at(-1)?.kind).toBe("synchronized");
      expect(streamedPages.slice(0, -1).every((item) => item.kind === "snapshotPage")).toBe(true);
      expect(decodeEvent(firstPage.events[0]!).eventId).toBe("obs-evt-pr");
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "folds real ObservationQuery.subscribeStream subscription deletion cascades cleanly into client-runtime ObservationProjectionState",
  () =>
    Effect.gen(function* () {
      yield* insertBaseFixtures;
      const sql = yield* SqlClient.SqlClient;
      const query = yield* ObservationQuery.ObservationQuery;
      const eventStore = yield* OrchestrationEventStore;

      yield* sql`
        INSERT INTO exodus_observation_correlations (
          correlation_id, event_id, target_kind, target_id, created_at
        ) VALUES (
          'obs-corr-pr', 'obs-evt-pr', 'project', ${projectA}, ${t1}
        )
      `;
      yield* sql`
        INSERT INTO exodus_source_disclosure_grants (
          disclosure_id, target_bot_id, rule_id, source_id, source_revision, subscription_id,
          expires_at, revoked_at, revision, command_request_id, created_at, updated_at
        ) VALUES (
          ${disclosureA}, ${botA}, NULL, NULL, NULL, ${subProject},
          NULL, NULL, 1, ${reqSeed}, ${t1}, ${t1}
        )
      `;

      const synced = yield* Deferred.make<void>();
      const fiber = yield* query.subscribeStream().pipe(
        Stream.tap((item) =>
          item.kind === "synchronized" ? Deferred.succeed(synced, undefined) : Effect.void,
        ),
        Stream.takeUntil(
          (item) =>
            item.kind === "delta" &&
            item.delta.change.kind === "remove" &&
            item.delta.change.key.entity === "disclosure_grant" &&
            item.delta.change.key.disclosureId === disclosureA,
        ),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(synced);

      const deletedSub = decodeSub({
        subscriptionId: subProject,
        sourceKind: "pull_request",
        targetKey: "repo/pr#1",
        credentialScopeKey: "cred:a",
        filterDigest: "digest:a",
        ownerKind: "project",
        ownerId: projectA,
        projectId: projectA,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "deleted",
        version: 2,
        createdAt: t0,
        updatedAt: t2,
      });

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE exodus_observation_subscriptions
            SET status = 'deleted', version = 2, updated_at = ${t2}
            WHERE subscription_id = ${subProject}
          `;
          yield* ObservationQuery.appendObservationEventsInTx(sql, [
            {
              eventId: EventId.make("oe-delete-sub-project"),
              requestId: reqSeed,
              occurredAt: t2,
              change: { kind: "upsert", entity: { entity: "subscription", value: deletedSub } },
            },
          ]);
        }),
      );
      yield* eventStore.notifyExodusCommitted;

      const streamItems = Array.from(yield* Fiber.join(fiber));
      const syncIndex = streamItems.findIndex((item) => item.kind === "synchronized");
      expect(syncIndex).toBeGreaterThan(0);

      const beforeDelete = foldObservationProjectionStream(streamItems.slice(0, syncIndex + 1));
      expect(beforeDelete.subscriptions[subProject]).toBeDefined();
      expect(beforeDelete.cursors[subProject]).toBeDefined();
      expect(beforeDelete.coverageIntervals[coverageIntervalKey(subProject, 1, 0)]).toBeDefined();
      expect(beforeDelete.events["obs-evt-pr"]).toBeDefined();
      expect(beforeDelete.correlations["obs-corr-pr"]).toBeDefined();
      expect(beforeDelete.rules[ruleA]).toBeDefined();
      expect(beforeDelete.deliveries["obs-del-ruleless-pr"]).toBeDefined();
      expect(beforeDelete.deliveries["obs-del-paused-exec"]).toBeDefined();
      expect(beforeDelete.disclosureGrants[disclosureA]).toBeDefined();

      const cascadeDeltas = streamItems.slice(syncIndex + 1);
      expect(cascadeDeltas).toHaveLength(9);
      const sequences = new Set(
        cascadeDeltas.map((item) => {
          expect(item.kind).toBe("delta");
          return item.kind === "delta" ? item.delta.cursor.sequence : -1;
        }),
      );
      expect(sequences.size).toBe(1);

      let incremental = emptyObservationProjectionState;
      for (const item of streamItems) {
        incremental = applyObservationProjectionStreamItem(incremental, item);
      }
      const afterDelete = foldObservationProjectionStream(streamItems);
      expect(incremental).toEqual(afterDelete);

      expect(afterDelete.subscriptions[subProject]).toBeUndefined();
      expect(afterDelete.cursors[subProject]).toBeUndefined();
      expect(afterDelete.coverageIntervals[coverageIntervalKey(subProject, 1, 0)]).toBeUndefined();
      expect(afterDelete.events["obs-evt-pr"]).toBeUndefined();
      expect(afterDelete.correlations["obs-corr-pr"]).toBeUndefined();
      expect(afterDelete.rules[ruleA]).toBeUndefined();
      expect(afterDelete.deliveries["obs-del-ruleless-pr"]).toBeUndefined();
      expect(afterDelete.deliveries["obs-del-paused-exec"]).toBeUndefined();
      expect(afterDelete.disclosureGrants[disclosureA]).toBeUndefined();

      expect(afterDelete.subscriptions[subBotB]).toBeDefined();
      expect(afterDelete.subscriptions[subPrivate]).toBeDefined();
      expect(afterDelete.rules[ruleB]).toBeDefined();
      expect(afterDelete.events["obs-evt-priv"]).toBeDefined();
      expect(afterDelete.automationGrants[grantA]).toBeDefined();
    }).pipe(Effect.provide(testLayer)),
);
