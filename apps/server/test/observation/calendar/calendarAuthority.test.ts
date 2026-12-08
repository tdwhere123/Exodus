// @effect-diagnostics-next-line nodeBuiltinImport:off -- Reproduce the browser registry digest using synthetic credentials.
import * as NodeCrypto from "node:crypto";
import { expect, it } from "@effect/vitest";
import {
  calendarSourceDefinition,
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "@exodus/connector-calendar/definition";
import { ObservationInstant } from "@exodus/contracts/observation";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { layerFromDefinitions, EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { externalAccountCredentialScopeKey } from "../../../src/access/secrets/oauthTokenManager.ts";
import { isPrivateObservationSourceLive } from "../../../src/observation/subscription/externalCollectionAuthority.ts";
import {
  createSubscription,
  deleteSubscription,
  setSubscriptionStatus,
  updateSubscription,
} from "../../../src/observation/subscription/subscriptionCrud.ts";
import { layerReaderDatabase } from "../../testkit/sqlite/SqliteRouting.ts";
import { roomId } from "../../access/session/Authorization.testkit.ts";
import { calendarCollectionConfig } from "../../../src/composition/connectors/calendarObservationCollector.ts";

const at = ObservationInstant.make("2026-12-07T00:00:00.000Z");
const sandbox = Layer.merge(
  layerFromDefinitions([calendarSourceDefinition]).pipe(Layer.orDie),
  layerReaderDatabase,
);

it.effect(
  "cannot retarget a direct calendar subscription to an account-backed one, or attach Google to a Room",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const registry = yield* EnvironmentSourceRegistry;
      const accountId = "calendar-test-only";
      const scopeKey = externalAccountCredentialScopeKey(CALENDAR_GOOGLE_CONNECTOR_KIND, accountId);
      const scopes = '["' + CALENDAR_GOOGLE_READONLY_SCOPE + '"]';
      yield* sql`
      INSERT INTO exodus_external_accounts (
        account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
        secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
      ) VALUES (${accountId}, ${CALENDAR_GOOGLE_CONNECTOR_KIND}, 'synthetic', ${scopes},
        ${scopeKey}, 'active', 1, 1, 'https://fixture.invalid/auth', 'https://fixture.invalid/token', ${at}, ${at})
    `;
      const identity = {
        sourceKind: calendarSourceDefinition.kind,
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
      } as const;
      const ics = { access: "ics", feedUrl: "https://fixture.invalid/timetable.ics" } as const;
      const directConfig = {
        targetKey: normalizeCalendarTarget(ics),
        filterDigest: normalizeCalendarFilterDigest(ics),
        credentialScopeKey: "synthetic-direct",
      };
      const google = { access: "google", accountId } as const;
      const googleConfig = {
        targetKey: normalizeCalendarTarget(google),
        filterDigest: normalizeCalendarFilterDigest(google),
        credentialScopeKey: scopeKey,
      };
      const direct = yield* createSubscription(
        {
          command: "observation.subscription.create",
          requestId: RequestId.make("create-direct"),
          payload: { ...identity, ...directConfig },
        },
        at,
        registry,
      );
      const account = yield* createSubscription(
        {
          command: "observation.subscription.create",
          requestId: RequestId.make("create-account"),
          payload: { ...identity, ...googleConfig },
        },
        at,
        registry,
      );
      for (const [prior, next] of [
        [direct.subscription, googleConfig],
        [account.subscription, directConfig],
      ] as const) {
        const refused = yield* updateSubscription(
          {
            command: "observation.subscription.update",
            requestId: RequestId.make("retarget:" + prior.subscriptionId),
            expectedVersion: prior.version,
            payload: { subscriptionId: prior.subscriptionId, ...next },
          },
          at,
          registry,
        ).pipe(Effect.flip);
        expect(refused).toEqual({ _tag: "target_invalidated" });
      }
      const wrongScope = yield* createSubscription(
        {
          command: "observation.subscription.create",
          requestId: RequestId.make("create-room"),
          payload: { ...identity, ...googleConfig, ownerKind: "room", ownerId: roomId },
        },
        at,
        registry,
      ).pipe(Effect.flip);
      expect(wrongScope).toEqual({ _tag: "target_invalidated" });
      const malformed = yield* createSubscription(
        {
          command: "observation.subscription.create",
          requestId: RequestId.make("create-malformed"),
          payload: { ...identity, ...googleConfig, filterDigest: "invalid-filter" },
        },
        at,
        registry,
      ).pipe(Effect.flip);
      expect(malformed).toEqual({ _tag: "target_invalidated" });
      const live = isPrivateObservationSourceLive(registry);
      expect(yield* live(direct.subscription.subscriptionId)).toBe(true);
      expect(yield* live(account.subscription.subscriptionId)).toBe(true);
      yield* sql`UPDATE exodus_external_accounts SET status='revoked', revoked_at=${at} WHERE account_id=${accountId}`;
      expect(yield* live(account.subscription.subscriptionId)).toBe(false);
      expect(yield* live(direct.subscription.subscriptionId)).toBe(true);
    }).pipe(Effect.provide(sandbox)),
);

const calDavRegistry = (
  url: string,
  credential: unknown,
  extra: Readonly<Record<string, unknown>> = {},
) => {
  const body = JSON.stringify({
    access: "caldav",
    calendarUrl: url,
    username: "fixture-user",
    credential,
    ...extra,
  });
  const digest = NodeCrypto.createHash("sha256").update(body, "utf8").digest("hex");
  return {
    targetKey: url,
    filterDigest: `registry:v1:${digest}:${body}`,
    credentialScopeKey: `registry:${digest}`,
  };
};

it.effect(
  "CalDAV admission rejects unsafe legacy credentials and non-personal scope before SQLite",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const registry = yield* EnvironmentSourceRegistry;
      const identity = {
        sourceKind: calendarSourceDefinition.kind,
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
      } as const;
      const uri = "https://fixture.invalid/cal/";
      const reference = JSON.stringify({ provider: "fixture", reference: "caldav/fixture" });
      const valid = calDavRegistry(uri, reference);
      const admitted = yield* createSubscription(
        {
          command: "observation.subscription.create",
          requestId: RequestId.make("caldav-admitted"),
          payload: { ...identity, ...valid },
        },
        at,
        registry,
      );
      expect(admitted.subscription.credentialScopeKey).toBe(valid.credentialScopeKey);
      for (const [n, fields] of [
        calDavRegistry(uri, "fixture-not-a-reference"),
        calDavRegistry("http://fixture.invalid/cal/", reference),
        calDavRegistry(
          uri,
          JSON.stringify({ provider: "fixture", reference: "caldav/fixture", extra: "fixture" }),
        ),
        calDavRegistry(uri, reference, { unexpected: "fixture" }),
        { ...valid, credentialScopeKey: "registry:unbound" },
        { ...valid, ownerKind: "room" as const, ownerId: roomId },
      ].entries()) {
        const denied = yield* createSubscription(
          {
            command: "observation.subscription.create",
            requestId: RequestId.make(`caldav-denied-${n}`),
            payload: { ...identity, ...fields },
          },
          at,
          registry,
        ).pipe(Effect.flip);
        expect(denied).toEqual({ _tag: "target_invalidated" });
      }
      const rows = yield* sql<{ count: number }>`
      SELECT COUNT(*) AS count FROM exodus_observation_subscriptions WHERE source_kind = 'external.calendar'
    `;
      expect(rows[0]?.count).toBe(1);
      const relink = yield* updateSubscription(
        {
          command: "observation.subscription.update",
          requestId: RequestId.make("caldav-retarget"),
          expectedVersion: admitted.subscription.version,
          payload: {
            subscriptionId: admitted.subscription.subscriptionId,
            ...calDavRegistry("https://another.fixture.invalid/cal/", reference),
          },
        },
        at,
        registry,
      ).pipe(Effect.flip);
      expect(relink).toEqual({ _tag: "target_invalidated" });
      expect(calendarCollectionConfig(admitted.subscription)?.access).toBe("caldav");

      // Simulate a row written by the earlier client, without ever using it for a connection.
      const legacy = calDavRegistry(uri, "fixture-not-a-reference");
      expect(calendarCollectionConfig({ ...admitted.subscription, ...legacy })).toBeUndefined();
      yield* sql`
      UPDATE exodus_observation_subscriptions
      SET filter_digest = ${legacy.filterDigest}, credential_scope_key = ${legacy.credentialScopeKey}
      WHERE subscription_id = ${admitted.subscription.subscriptionId}
    `;
      const payload = { subscriptionId: admitted.subscription.subscriptionId };
      const paused = yield* setSubscriptionStatus(
        {
          command: "observation.subscription.pause",
          requestId: RequestId.make("caldav-pause-old"),
          expectedVersion: admitted.subscription.version,
          payload,
        },
        at,
        registry,
      );
      expect(paused.subscription.status).toBe("paused");
      const resumed = yield* setSubscriptionStatus(
        {
          command: "observation.subscription.resume",
          requestId: RequestId.make("caldav-resume-old"),
          expectedVersion: paused.subscription.version,
          payload,
        },
        at,
        registry,
      ).pipe(Effect.flip);
      expect(resumed).toEqual({ _tag: "target_invalidated" });
      const removed = yield* deleteSubscription(
        {
          command: "observation.subscription.delete",
          requestId: RequestId.make("caldav-delete-old"),
          expectedVersion: paused.subscription.version,
          payload,
        },
        at,
      );
      expect(removed.subscription.status).toBe("deleted");
    }).pipe(Effect.provide(sandbox)),
);
