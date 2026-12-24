// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Protocol fixture listens on a local loopback socket.
import * as NodeHttp from "node:http";

import { expect, it } from "@effect/vitest";
import {
  CALENDAR_DEFAULT_AUDIENCE,
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  CALENDAR_SOURCE_KIND,
  CalendarSubscriptionConfig,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "@exodus/connector-calendar/definition";
import { EntityVersion, PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ObservationCollectBudget,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ExternalAccountRegistry } from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  ExternalAccountHttp,
  externalAccountCredentialScopeKey,
} from "../../../src/access/secrets/oauthTokenManager.ts";
import { makeCalendarObservationDriver } from "../../../src/composition/connectors/calendarObservationCollector.ts";
import { oauthRuntime } from "./calendarOAuthFixture.ts";

const budget = Schema.decodeSync(ObservationCollectBudget)({
  maxFacts: 20,
  timeoutMs: 5_000,
});
const config = Schema.decodeSync(CalendarSubscriptionConfig)({
  access: "google",
  accountId: "gcalrefresh",
  pollIntervalSeconds: 900,
  reminderLeadMinutes: 0,
});
const scope = Schema.decodeSync(ScopedObservationSubscription)({
  hostScope: {
    owner: CALENDAR_DEFAULT_AUDIENCE,
    credentialScopeKey: externalAccountCredentialScopeKey(
      CALENDAR_GOOGLE_CONNECTOR_KIND,
      "gcalrefresh",
    ),
    projectId: null,
    exclusiveBotId: null,
  },
  subscriptionId: "cal-refresh",
  sourceKind: CALENDAR_SOURCE_KIND,
  trustTier: "external_untrusted",
  configVersion: PositiveInt.make(1),
  config,
  normalizedTarget: normalizeCalendarTarget(config),
  normalizedFilter: normalizeCalendarFilterDigest(config),
  audience: CALENDAR_DEFAULT_AUDIENCE,
  cursor: null,
  version: EntityVersion.make(1),
});

const listen = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ origin: string; requests: number; close: NodeHttp.Server }>((resolve) => {
        const state = { origin: "", requests: 0, close: undefined as unknown as NodeHttp.Server };
        const server = NodeHttp.createServer((_request, response) => {
          state.requests += 1;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ items: [], nextSyncToken: "sync-1" }));
        });
        state.close = server;
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (address === null || typeof address === "string") throw new Error("no bind");
          state.origin = "http://127.0.0.1:" + address.port;
          resolve(state);
        });
      }),
  ),
  (opened) =>
    Effect.promise(() => new Promise<void>((resolve) => opened.close.close(() => resolve()))),
);

it.live.each([
  [503, "unavailable", "transient_unavailable"],
  [500, "internal", "transient_unavailable"],
  [400, JSON.stringify({ error: "invalid_grant" }), "auth_failed"],
  [401, "", "auth_failed"],
] as const)(
  "maps a Calendar token refresh answered %i (body %s) to the expected collector error",
  ([refreshStatus, refreshBody, expected]) =>
    Effect.gen(function* () {
      const opened = yield* listen;
      let refreshes = 0;
      const http = ExternalAccountHttp.of({
        postForm: ({ body }) => {
          if (new URLSearchParams(body).get("grant_type") === "refresh_token") {
            refreshes += 1;
            return Effect.succeed({ status: refreshStatus, bodyText: refreshBody });
          }
          // Already inside the refresh skew, so the next read must refresh.
          return Effect.succeed({
            status: 200,
            bodyText: JSON.stringify({
              access_token: "access-1",
              refresh_token: "refresh-1",
              scope: CALENDAR_GOOGLE_READONLY_SCOPE,
              expires_in: 1,
              token_type: "Bearer",
            }),
          });
        },
        get: () => Effect.succeed({ status: 204, bodyText: "" }),
      });
      yield* Effect.gen(function* () {
        const accounts = yield* ExternalAccountRegistry;
        yield* accounts.create({
          accountId: "gcalrefresh",
          connectorKind: CALENDAR_GOOGLE_CONNECTOR_KIND,
          subject: "ada@example.com",
          scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
          authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
        });
        const begun = yield* accounts.beginAuthorization({
          accountId: "gcalrefresh",
          authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
          tokenUrl: "https://oauth2.googleapis.com/token",
          clientId: "byo-client",
          redirectUri: "http://127.0.0.1/callback",
          scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
        });
        yield* accounts.completeAuthorization({
          accountId: "gcalrefresh",
          code: "code-1",
          state: begun.state,
        });
        const driver = makeCalendarObservationDriver({
          permitLoopback: true,
          googleOrigin: `${opened.origin}/calendar/v3`,
        });
        const failure = yield* driver.collect(scope, null, budget).pipe(Effect.flip);
        expect(refreshes).toBeGreaterThan(0);
        expect(failure._tag).toBe(expected);
        expect(opened.requests).toBe(0);
        if (refreshStatus >= 500) {
          // The stored grant survives a transient refresh failure and is reused later.
          expect((yield* accounts.get("gcalrefresh"))?.status).toBe("active");
        }
      }).pipe(Effect.provide(oauthRuntime(http)));
    }),
);
