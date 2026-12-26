import { assert, it } from "@effect/vitest";
import { makeCalendarCollectorDriver } from "@exodus/connector-calendar/collector";
import {
  calendarSourceDefinition,
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "@exodus/connector-calendar/definition";
import { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { externalAccountCredentialScopeKey } from "../../../src/access/secrets/oauthTokenManager.ts";
import { reconcileObservationSubscriptionsOnStartup } from "../../../src/automation/delivery/observationRecovery.ts";
import { collectConnectorBatch } from "../../../src/composition/connectors/collectConnectorBatch.ts";
import { layerObservationSources } from "../../../src/composition/connectors/observationCollectors.ts";
import { createSubscriptionInTx } from "../../../src/observation/truth/observationStore.ts";
import { readObservationLedgerCursor } from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as ObservationFactSinkLive from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";

const services = ObservationFactSinkLive.layer.pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provideMerge(layerObservationSources),
  Layer.provideMerge(Sqlite.layerMemory),
);

it.effect.each(["matching", "stale"] as const)(
  "resumes a completed calendar delta across restart with a %s private checkpoint",
  (scenario) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const accountId = "calendar-test";
      const subscriptionId = ObservationSubscriptionId.make("calendar-recovery");
      const scopeKey = externalAccountCredentialScopeKey(CALENDAR_GOOGLE_CONNECTOR_KIND, accountId);
      const config = { access: "google", accountId, reminderLeadMinutes: 15 } as const;
      const at = "2026-11-27T00:00:00.000Z";
      yield* TestClock.setTime(Date.parse(at));
      yield* sql`
        INSERT INTO exodus_external_accounts (
          account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
          secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
        ) VALUES (${accountId}, ${CALENDAR_GOOGLE_CONNECTOR_KIND}, 'synthetic',
          ${JSON.stringify([CALENDAR_GOOGLE_READONLY_SCOPE])}, ${scopeKey}, 'active', 1, 1,
          'https://fixture.invalid/authorize', 'https://fixture.invalid/token', ${at}, ${at})
      `;
      const sub = yield* createSubscriptionInTx({
        subscriptionId,
        sourceKind: calendarSourceDefinition.kind,
        targetKey: normalizeCalendarTarget(config),
        credentialScopeKey: scopeKey,
        filterDigest: normalizeCalendarFilterDigest(config),
        ownerKind: "user_private",
        ownerId: "user",
        status: "active",
        projectId: null,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        createdAt: at,
        updatedAt: at,
      });
      const anchors: Array<string | undefined> = [];
      const appointment = {
        id: "test-id",
        iCalUID: "meeting",
        summary: "Original",
        status: "confirmed",
        start: { dateTime: "2026-11-28T09:00:00Z" },
        end: { dateTime: "2026-11-28T10:00:00Z" },
      };
      let items: unknown[] = [appointment];
      const driver = makeCalendarCollectorDriver({
        perform: (request) => {
          if (request.kind !== "google") return Effect.die("Unexpected request");
          anchors.push(request.query.syncToken);
          return Effect.succeed({
            status: 200,
            headers: {},
            body: new TextEncoder().encode(
              JSON.stringify({ items, nextSyncToken: "anchor-" + anchors.length }),
            ),
          });
        },
      });
      const read = readObservationLedgerCursor(subscriptionId);
      const poll = Effect.gen(function* () {
        yield* collectConnectorBatch(sub, yield* read, driver, config, driver.collectCheckpoint);
      });
      yield* poll;
      items = [];
      yield* poll;
      assert.equal((yield* read)?.coverageMode, "full_catchup");
      if (scenario === "stale")
        yield* sql`UPDATE exodus_calendar_checkpoints SET cursor_version = 1`;
      const restart = "2026-11-27T00:01:00.000Z";
      yield* TestClock.setTime(Date.parse(restart));
      yield* reconcileObservationSubscriptionsOnStartup(restart);
      const checkpoint = sql`SELECT cursor_version FROM exodus_calendar_checkpoints`;
      assert.deepEqual(yield* checkpoint, [{ cursor_version: scenario === "matching" ? 3 : 1 }]);
      assert.equal((yield* read)?.version, 3);
      if (scenario === "stale") {
        items = [appointment];
        yield* poll;
        assert.equal(anchors.at(-1), undefined);
        assert.equal((yield* read)?.historyGap?.reason, "calendar_checkpoint_missing");
      }
      items = [{ ...appointment, summary: "Updated" }];
      yield* poll;
      assert.equal(anchors.at(-1), scenario === "matching" ? "anchor-2" : "anchor-3");
      yield* poll;
      items = [{ id: appointment.id, status: "cancelled" }];
      yield* poll;
      items = [];
      yield* poll;
      assert.deepEqual(
        yield* sql`
        SELECT json_extract(payload_json, '$.factKind') AS kind FROM exodus_observation_events
        WHERE is_baseline = 0 ORDER BY rowid
      `,
        [{ kind: "event_created" }, { kind: "event_updated" }, { kind: "event_cancelled" }],
      );
      assert.deepEqual(yield* checkpoint, [{ cursor_version: (yield* read)?.version }]);
      assert.deepEqual(
        yield* sql`
        SELECT coverage_mode FROM exodus_observation_coverage_intervals WHERE cursor_version = 3
      `,
        [{ coverage_mode: "history_gap" }],
      );
    }).pipe(Effect.provide(services)),
);
