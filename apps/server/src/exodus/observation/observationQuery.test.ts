import { assert, expect, it } from "@effect/vitest";
import { ProjectId } from "@exodus/contracts";
import {
  BotId,
  EntityVersion,
  ObservationRuleId,
  ObservationSubscriptionId,
  SourceId,
} from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { runMigrations } from "../../persistence/Migrations.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as ObservationQuery from "./observationQuery.ts";
import * as ObservationStore from "./observationStore.ts";

const now = "2026-11-26T00:00:00.000Z";
const later = "2026-11-26T00:01:00.000Z";
const botA = BotId.make("bot:obs-a");
const botB = BotId.make("bot:obs-b");
const projectA = ProjectId.make("project:obs-a");
const subA = ObservationSubscriptionId.make("sub:obs-a");
const subB = ObservationSubscriptionId.make("sub:obs-b");
const ruleA = ObservationRuleId.make("rule:obs-a");
const ruleB = ObservationRuleId.make("rule:obs-b");

const testLayer = ObservationQuery.layer.pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
);

const seedSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      (${botA}, 'ObsA', 'sage', 'active', 1, 1, ${now}, ${now}),
      (${botB}, 'ObsB', 'blue', 'active', 0, 1, ${now}, ${now})
  `;
});

it.effect("reads filtered observation snapshots and streams incremental deltas", () =>
  Effect.gen(function* () {
    yield* seedSchema;
    yield* Effect.flatMap(SqlClient.SqlClient, (sql) =>
      sql.withTransaction(
        Effect.gen(function* () {
          yield* ObservationStore.createSubscriptionInTx({
            subscriptionId: subA,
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
            status: "active",
            createdAt: now,
            updatedAt: now,
          });
          yield* ObservationStore.createSubscriptionInTx({
            subscriptionId: subB,
            sourceKind: "webhook",
            targetKey: "hook:b",
            credentialScopeKey: "cred:b",
            filterDigest: "digest:b",
            ownerKind: "bot_private",
            ownerId: botB,
            projectId: null,
            exclusiveBotId: botB,
            schedule: null,
            nextDueAt: null,
            status: "active",
            createdAt: now,
            updatedAt: now,
          });
          yield* ObservationStore.createRuleInTx({
            ruleId: ruleA,
            subscriptionId: subA,
            executorKind: "bot_worker",
            responsibleBotId: botA,
            targetConversationId: null,
            targetProjectId: projectA,
            workflowName: null,
            coalesceWindowMs: 0,
            offlineCatchupEnabled: false,
            maxWakesPerWindow: 5,
            quotaWindowMs: 60_000,
            status: "active",
            createdAt: now,
            updatedAt: now,
          });
          yield* ObservationStore.createRuleInTx({
            ruleId: ruleB,
            subscriptionId: subB,
            executorKind: "bot_worker",
            responsibleBotId: botB,
            targetConversationId: null,
            targetProjectId: null,
            workflowName: null,
            coalesceWindowMs: 0,
            offlineCatchupEnabled: false,
            maxWakesPerWindow: 5,
            quotaWindowMs: 60_000,
            status: "active",
            createdAt: now,
            updatedAt: now,
          });
        }),
      ),
    );

    const query = yield* ObservationQuery.ObservationQuery;
    const all = yield* query.snapshot();
    expect(all.subscriptions?.map((s) => s.subscriptionId)).toEqual([subA, subB]);
    expect(all.rules?.map((r) => r.ruleId)).toEqual([ruleA, ruleB]);

    const onlyBotA = yield* query.snapshot({ botId: botA });
    expect(onlyBotA.subscriptions?.map((s) => s.subscriptionId)).toEqual([subA]);
    expect(onlyBotA.rules?.map((r) => r.ruleId)).toEqual([ruleA]);

    const firstReceived = yield* Deferred.make<void>();
    const streamFiber = yield* query
      .subscribe({ subscriptionId: subA })
      .pipe(
        Stream.tap((item) =>
          item.kind === "snapshot" ? Deferred.succeed(firstReceived, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );

    yield* Deferred.await(firstReceived);
    yield* Effect.flatMap(SqlClient.SqlClient, (sql) =>
      ObservationStore.recordObservationFactInTx({
        subscriptionId: subA,
        expectedSubscriptionVersion: EntityVersion.make(1),
        dedupeKey: "pr:opened:1",
        occurredAt: later,
        receivedAt: later,
        relayReceivedAt: null,
        summaryTitle: "PR opened",
        payload: { number: 1 },
        createdAt: later,
        notificationView: true,
        cursor: {
          cursorValue: "c1",
          coverageMode: "latest_snapshot",
          coveredFromAt: null,
          coveredThroughAt: later,
          gapReason: null,
          lastSyncAt: later,
          expectedVersion: null,
        },
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    );
    yield* Effect.flatMap(OrchestrationEventStore.OrchestrationEventStore, (events) =>
      events.notifyExodusCommitted,
    );

    const collected = Array.from(yield* Fiber.join(streamFiber));
    expect(collected[0]?.kind).toBe("snapshot");
    expect(collected[1]?.kind).toBe("upsert_cursor");
    assert.isTrue(SourceId.make("src-check") !== undefined);
  }).pipe(Effect.provide(testLayer)),
);
