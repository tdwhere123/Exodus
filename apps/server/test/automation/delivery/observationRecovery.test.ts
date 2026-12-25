import { assert, it } from "@effect/vitest";
import { EntityVersion, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { BUILTIN_OBSERVATION_SOURCE_KINDS as builtins } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  createSubscriptionInTx,
  readCursorInTx,
  upsertCursorInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../../../src/automation/delivery/observationRecovery.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import {
  batch,
  memoryLedger,
  seedPrivateWorkflowRule,
  seedSubscription,
} from "../../observation/truth/observationLedger.testkit.ts";

const at = "2026-11-26T00:00:00.000Z";

it.effect("pages pre-existing subscriptions and wakes without claiming new live work", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sink = yield* ObservationFactSink;
    const subscriptionId = ObservationSubscriptionId.make("feed");
    const source = { subscriptionId, sourceKind: builtins.workflow };
    yield* TestClock.setTime(Date.parse(at));
    yield* seedSubscription(subscriptionId, source.sourceKind);
    yield* seedPrivateWorkflowRule(subscriptionId, "recover", at);
    const keys = Array.from({ length: 70 }, (_, i) => `key-${i}`);
    const first = yield* sink.commit(batch(keys, 1, source), null);
    yield* drainAutomationFeed();
    // The scheduler drains this fact after the existing deliveries have been frozen.
    yield* sink.commit(batch(["live"], 2, source), first.cursor.version);
    for (const key of keys) yield* seedSubscription(ObservationSubscriptionId.make(key), "webhook");
    yield* sql`
      CREATE TEMP TRIGGER add_late_subscription AFTER INSERT ON exodus_observation_cursors
      WHEN NEW.subscription_id = 'key-0' BEGIN
        INSERT INTO exodus_observation_subscriptions (
          subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
        ) SELECT 'zz-late', source_kind, target_key, credential_scope_key, filter_digest,
          owner_kind, owner_id, status, version, created_at, updated_at
          FROM exodus_observation_subscriptions WHERE subscription_id = NEW.subscription_id;
      END
    `;
    const report = yield* reconcileObservationSubscriptionsOnStartup(at);
    assert.equal(report.deniedAuth, 70);
    assert.deepEqual(
      yield* sql`
      SELECT count(*) AS count FROM exodus_observation_cursors
      WHERE subscription_id LIKE 'key-%' AND coverage_mode = 'history_gap'
    `,
      [{ count: 70 }],
    );
    assert.lengthOf(
      yield* sql`
      SELECT 1 FROM exodus_observation_subscriptions WHERE subscription_id = 'zz-late'
    `,
      1,
    );
    assert.isUndefined(yield* readCursorInTx(ObservationSubscriptionId.make("zz-late")));
    assert.deepEqual(
      yield* sql`
      SELECT event.dedupe_key AS key FROM exodus_observation_deliveries AS delivery
      JOIN exodus_observation_events AS event ON event.event_id = json_extract(delivery.event_ids_json, '$[0]')
      WHERE delivery.rule_id = 'recover' AND delivery.status = 'pending'
    `,
      [{ key: "live" }],
    );
    assert.deepEqual(
      yield* sql`
      SELECT name FROM sqlite_temp_master WHERE type = 'table' AND name LIKE 'observation_%'
    `,
      [],
    );
  }).pipe(Effect.provide(memoryLedger)),
);

it.effect("applies the same startup coverage policy to legacy and namespaced source kinds", () =>
  Effect.gen(function* () {
    const cases = [
      ["schedule", "latest_snapshot"],
      [builtins.schedule, "latest_snapshot"],
      ["pull_request", "latest_snapshot"],
      [builtins.pullRequest, "latest_snapshot"],
      ["issue", "latest_snapshot"],
      [builtins.issue, "latest_snapshot"],
      ["webhook", "history_gap"],
      [builtins.webhook, "history_gap"],
      ["workflow", "history_gap"],
      [builtins.workflow, "history_gap"],
      ["host_perception", "history_gap"],
      [builtins.hostPerception, "history_gap"],
      ["connector.retired-feed", "history_gap"],
    ] as const;
    for (const [sourceKind] of cases) {
      const subscription = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make(sourceKind),
        sourceKind,
        targetKey: "target",
        credentialScopeKey: "credentials",
        filterDigest: "all",
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule:
          sourceKind === "schedule" || sourceKind === builtins.schedule
            ? { type: "interval", everyMs: 60_000 }
            : null,
        nextDueAt: null,
        status: "active",
        createdAt: at,
        updatedAt: at,
      });
      yield* upsertCursorInTx({
        subscriptionId: subscription.subscriptionId,
        cursorValue: "snapshot",
        coverageMode: "latest_snapshot",
        coveredFromAt: at,
        coveredThroughAt: at,
        gapReason: null,
        lastSyncAt: at,
        expectedVersion: null,
        expectedSubscriptionVersion: subscription.version,
      });
    }

    const startedAt = "2026-11-26T00:00:05.000Z";
    yield* TestClock.setTime(Date.parse(startedAt));
    yield* reconcileObservationSubscriptionsOnStartup(startedAt);
    for (const [sourceKind, coverageMode] of cases) {
      const cursor = yield* readCursorInTx(ObservationSubscriptionId.make(sourceKind));
      assert.include(cursor, {
        coverageMode,
        version: EntityVersion.make(coverageMode === "history_gap" ? 2 : 1),
      });
      if (sourceKind === "connector.retired-feed") {
        assert.equal(cursor?.gapReason, "Source continuity across process loss is unverified.");
      }
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
