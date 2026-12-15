import * as Clock from "effect/Clock";
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalDateInEffect:off - protocol fixtures listen on a local loopback socket and stamp events inside the default window.
import * as NodeHttp from "node:http";
import * as NodeFS from "node:fs";
import * as NodeHttps from "node:https";
import * as NodeTls from "node:tls";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CALENDAR_DEFAULT_AUDIENCE,
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  CALENDAR_SOURCE_KIND,
  CalendarSubscriptionConfig,
  calendarSourceDefinition,
  normalizeCalendarFilterDigest,
  normalizeCalendarTarget,
} from "@exodus/connector-calendar/definition";
import { EntityVersion, PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  ObservationCollectBudget,
  ScopedObservationSubscription,
} from "@exodus/observation-core/collector";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as ConfigProvider from "effect/ConfigProvider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as TestClock from "effect/testing/TestClock";
import { EXODUS_EXTERNAL_ACCOUNT_METHODS as methods } from "@exodus/contracts/protocol/rpc";
import { makeExternalAccountHandlers } from "../../../src/transport/ws/handlers/externalAccountHandlers.ts";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { SecretResolver } from "@exodus/secret-provider-core/server/SecretResolver";

import {
  ExternalAccountRegistry,
  layer as externalAccountLayer,
} from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  ExternalAccountHttp,
  OAuthTokenManager,
  externalAccountCredentialScopeKey,
  layer as tokenLayer,
} from "../../../src/access/secrets/oauthTokenManager.ts";
import * as ServerSecretStoreLayer from "../../../src/access/secrets/ServerSecretStore.ts";
import { makeCalendarObservationDriver } from "../../../src/composition/connectors/calendarObservationCollector.ts";
import { layerObservationSources } from "../../../src/composition/connectors/observationCollectors.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { OutboundDnsLookup } from "../../../src/platform/http/outboundUrlGuard.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const decodeConfig = Schema.decodeUnknownSync(CalendarSubscriptionConfig, {
  onExcessProperty: "error",
});
const decodeSubscription = Schema.decodeUnknownSync(ScopedObservationSubscription, {
  onExcessProperty: "error",
});
const decodeBudget = Schema.decodeUnknownSync(ObservationCollectBudget);
const budget = decodeBudget({ maxFacts: 20, timeoutMs: 5_000 });

function stamp(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(".000Z", "Z");
}

function scoped(config: CalendarSubscriptionConfig, id: string, credentialScopeKey: string) {
  return decodeSubscription({
    hostScope: {
      owner: CALENDAR_DEFAULT_AUDIENCE,
      credentialScopeKey,
      projectId: null,
      exclusiveBotId: null,
    },
    subscriptionId: id,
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
}

interface OpenServer {
  readonly origin: string;
  readonly requests: Array<{
    readonly method: string;
    readonly url: string;
    readonly headers: NodeHttp.IncomingHttpHeaders;
  }>;
}

function listen(
  handler: (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => void,
  tls?: { readonly key: string; readonly cert: string },
) {
  const requests: OpenServer["requests"] = [];
  return Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<OpenServer & { readonly close: NodeHttp.Server | NodeHttps.Server }>(
          (resolve) => {
            const onRequest = (
              request: NodeHttp.IncomingMessage,
              response: NodeHttp.ServerResponse,
            ) => {
              requests.push({
                method: request.method ?? "",
                url: request.url ?? "",
                headers: request.headers,
              });
              handler(request, response);
            };
            const server =
              tls === undefined
                ? NodeHttp.createServer(onRequest)
                : NodeHttps.createServer(tls, onRequest);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (address === null || typeof address === "string")
                throw new Error("calendar fixture did not bind");
              resolve({
                origin: (tls === undefined ? "http" : "https") + "://127.0.0.1:" + address.port,
                requests,
                close: server,
              });
            });
          },
        ),
    ),
    (opened) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            opened.close.close(() => resolve());
          }),
      ),
  );
}

const oauthHttp = ExternalAccountHttp.of({
  postForm: () =>
    Effect.succeed({
      status: 200,
      bodyText: JSON.stringify({
        access_token: "access-1",
        refresh_token: "refresh-1",
        scope: CALENDAR_GOOGLE_READONLY_SCOPE,
        expires_in: 7200,
        token_type: "Bearer",
      }),
    }),
  get: () => Effect.succeed({ status: 204, bodyText: "" }),
});
const oauthDns = Layer.succeed(OutboundDnsLookup, {
  resolve: () => Effect.succeed(["1.1.1.1"]),
});
const oauthConfig = ServerConfig.layerTest(process.cwd(), { prefix: "be17-calendar-" }).pipe(
  Layer.provide(NodeServices.layer),
);
const oauthSecrets = ServerSecretStoreLayer.layer.pipe(
  Layer.provide(oauthConfig),
  Layer.provide(NodeServices.layer),
);
const oauthRuntime = (http = oauthHttp) =>
  externalAccountLayer.pipe(
    Layer.provideMerge(
      tokenLayer.pipe(
        Layer.provide(Layer.succeed(ExternalAccountHttp, http)),
        Layer.provide(oauthDns),
      ),
    ),
    Layer.provide(oauthDns),
    Layer.provideMerge(oauthSecrets),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(NodeServices.layer),
    Layer.provide(NodeCrypto.layer),
  );

it.effect("registers an untrusted calendar source with catch-up and snapshot coverage", () =>
  Effect.gen(function* () {
    const registry = yield* EnvironmentSourceRegistry;
    const found = yield* registry.lookup(CALENDAR_SOURCE_KIND);
    expect(found.kind).toBe("found");
    if (found.kind !== "found") return;
    expect(found.definition.trustTier).toBe("external_untrusted");
    expect([...found.definition.supportedCoverageModes]).toEqual([
      "full_catchup",
      "latest_snapshot",
    ]);
    expect(calendarSourceDefinition.trustTier).toBe("external_untrusted");
    expect(CALENDAR_DEFAULT_AUDIENCE.kind).toBe("user_private");
    expect(
      normalizeCalendarFilterDigest(
        decodeConfig({
          access: "ics",
          feedUrl: "https://example.com/calendar.ics",
          pollIntervalSeconds: 86_400,
          pastDays: 7,
          futureDays: 60,
          reminderLeadMinutes: 1_440,
        }),
      ).length,
    ).toBeLessThanOrEqual(1024);
  }).pipe(Effect.provide(layerObservationSources)),
);

it.live(
  "requires offline, read-only Google Calendar consent and rejects a broadened refresh",
  () => {
    const responses = [
      { scope: CALENDAR_GOOGLE_READONLY_SCOPE },
      { scope: "https://www.googleapis.com/auth/calendar", refresh_token: "wrong" },
      { scope: CALENDAR_GOOGLE_READONLY_SCOPE, refresh_token: "first" },
      { scope: CALENDAR_GOOGLE_READONLY_SCOPE },
      { scope: CALENDAR_GOOGLE_READONLY_SCOPE + " extra" },
      { scope: CALENDAR_GOOGLE_READONLY_SCOPE, refresh_token: "retry" },
    ];
    const grants: string[] = [];
    const http = ExternalAccountHttp.of({
      postForm: ({ body }) =>
        Effect.sync(() => {
          const form = new URLSearchParams(body);
          grants.push(form.get("grant_type") ?? "");
          if (form.get("grant_type") === "refresh_token")
            expect(form.get("refresh_token")).toBe("first");
          return {
            status: 200,
            bodyText: JSON.stringify({
              ...responses.shift(),
              access_token: "access-" + grants.length,
              expires_in: grants.length === 6 ? 7200 : 1,
            }),
          };
        }),
      get: () => Effect.die("no external calls"),
    });
    return Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      const tokens = yield* OAuthTokenManager;
      const accountId = "gcal-offline";
      const input = {
        accountId,
        authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
      };
      const registration = {
        ...input,
        connectorKind: CALENDAR_GOOGLE_CONNECTOR_KIND,
        subject: "Calendar",
      };
      const auth = { ...input, clientId: "byo-client", redirectUri: "http://127.0.0.1/callback" };
      expect(
        (yield* Effect.flip(
          accounts.create({ ...registration, tokenUrl: "https://example.com/token" }),
        )).reason,
      ).toBe("url_rejected");
      expect(
        (yield* Effect.flip(accounts.create({ ...registration, scopes: ["calendar"] }))).reason,
      ).toBe("invalid_request");
      yield* accounts.create(registration);
      expect(
        (yield* Effect.flip(
          accounts.beginAuthorization({ ...auth, scopes: [...input.scopes, "extra"] }),
        )).reason,
      ).toBe("invalid_request");
      const authorize = Effect.gen(function* () {
        const { authorizationUrl, state } = yield* accounts.beginAuthorization(auth);
        const query = new URL(authorizationUrl).searchParams;
        expect(query.getAll("scope")).toEqual([CALENDAR_GOOGLE_READONLY_SCOPE]);
        expect(query.get("access_type")).toBe("offline");
        expect(query.get("prompt")).toBe("consent");
        expect(query.get("code_challenge_method")).toBe("S256");
        return yield* accounts.completeAuthorization({ accountId, state, code: "fixture-code" });
      });
      for (let i = 0; i < 2; i++) {
        expect((yield* Effect.flip(authorize)).reason).toBe("token_rejected");
        expect((yield* accounts.get(accountId))?.status).toBe("pending");
      }
      yield* authorize;
      expect(yield* tokens.accessToken(accountId)).toBe("access-4");
      expect((yield* Effect.flip(tokens.accessToken(accountId))).reason).toBe("token_rejected");
      expect((yield* accounts.get(accountId))?.status).toBe("pending");
      yield* authorize;
      expect(yield* tokens.accessToken(accountId)).toBe("access-6");
      expect(grants).toEqual([
        "authorization_code",
        "authorization_code",
        "authorization_code",
        "refresh_token",
        "refresh_token",
        "authorization_code",
      ]);
    }).pipe(Effect.provide(oauthRuntime(http)));
  },
);

it.effect(
  "isolates the Calendar desktop callback from Gmail, retries decline and stops on revoke",
  () =>
    Effect.gen(function* () {
      const rpc = yield* makeExternalAccountHandlers();
      const accountId = "calendar-desktop";
      const clientId = "calendar-test.apps.googleusercontent.com";
      const input = { accountId, callback: "calendar_desktop" } as const;
      const list = rpc[methods.list];
      const begin = rpc[methods.beginAuthorization];
      const registration = {
        accountId,
        connectorKind: CALENDAR_GOOGLE_CONNECTOR_KIND,
        subject: "Personal Calendar",
        scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
        authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
      };
      yield* rpc[methods.create](registration);
      expect((yield* list()).calendarDesktop).toEqual({ configured: false, waitingFor: null });
      expect(yield* Effect.flip(begin(input))).toMatchObject({ reason: "invalid_request" });
      expect(yield* Effect.flip(begin({ accountId, callback: "gmail_desktop" }))).toMatchObject({
        reason: "invalid_request",
      });
      const redirect = Effect.gen(function* () {
        const start = yield* begin({ ...input, clientId });
        const query = new URL(start.authorizationUrl).searchParams;
        expect(query.get("client_id")).toBe(clientId);
        expect(query.get("scope")).toBe(CALENDAR_GOOGLE_READONLY_SCOPE);
        expect(query.get("access_type")).toBe("offline");
        const pending = yield* list();
        expect(pending.calendarDesktop?.waitingFor).toBe(accountId);
        expect(pending.gmailDesktop?.waitingFor).toBeNull();
        const url = new URL(query.get("redirect_uri")!);
        expect(url.hostname).toBe("127.0.0.1");
        url.searchParams.set("state", start.state);
        return url;
      });
      const denied = yield* redirect;
      denied.searchParams.set("error", "access_denied");
      expect((yield* HttpClient.get(denied)).status).toBe(400);
      yield* TestClock.adjust("1 second");
      expect((yield* list()).accounts[0]?.status).toBe("pending");
      const allowed = yield* redirect;
      allowed.searchParams.set("code", "synthetic");
      const ok = yield* HttpClient.get(allowed);
      expect(ok.status).toBe(200);
      expect(yield* ok.text).toContain("Google Calendar");
      yield* TestClock.adjust("1 second");
      expect((yield* list()).accounts[0]?.status).toBe("active");
      yield* rpc[methods.revoke]({ accountId });
      expect((yield* list()).accounts[0]?.status).toBe("revoked");
      const other = "calendar-cancel";
      yield* rpc[methods.create]({ ...registration, accountId: other });
      yield* begin({ ...input, accountId: other, clientId });
      yield* rpc[methods.revoke]({ accountId: other });
      yield* TestClock.adjust("1 second");
      expect((yield* list()).calendarDesktop?.waitingFor).toBeNull();
      expect((yield* list()).accounts.every((a) => a.status === "revoked")).toBe(true);
    }).pipe(
      Effect.provide(
        oauthRuntime().pipe(
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                EXODUS_GMAIL_OAUTH_CLIENT_ID: "gmail-test.apps.googleusercontent.com",
                EXODUS_GOOGLE_OAUTH_CLIENT_ID: "profile-test.apps.googleusercontent.com",
              }),
            ),
          ),
          Layer.provideMerge(FetchHttpClient.layer),
        ),
      ),
    ),
);

it.live("syncs Google Calendar, records a 410 history gap, and stops after revoke", () =>
  Effect.gen(function* () {
    const start = new Date((yield* Clock.currentTimeMillis) + 2 * 86_400_000).toISOString();
    const event = {
      id: "evt-1",
      iCalUID: "evt-1@exodus",
      status: "confirmed",
      summary: "Review @Bot <script>x</script>",
      location: "Lab",
      start: { dateTime: start },
      end: { dateTime: new Date(Date.parse(start) + 3_600_000).toISOString() },
      attendees: [{ email: "ada@example.com", displayName: "Ada" }],
    };
    let fullReads = 0;
    const opened = yield* listen((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.method !== "GET") {
        response.writeHead(405);
        response.end();
        return;
      }
      const token = url.searchParams.get("syncToken");
      if (token === "sync-2") {
        response.writeHead(410);
        response.end("gone");
        return;
      }
      if (token === "sync-1") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            items: [{ ...event, summary: "Review moved" }],
            nextSyncToken: "sync-2",
          }),
        );
        return;
      }
      fullReads += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          items: [event],
          nextSyncToken: fullReads === 1 ? "sync-1" : "sync-3",
        }),
      );
    });
    const driver = makeCalendarObservationDriver({
      permitLoopback: true,
      googleOrigin: `${opened.origin}/calendar/v3`,
    });
    const blockedConfig = decodeConfig({
      access: "google",
      accountId: "gcalmain",
      pollIntervalSeconds: 900,
      reminderLeadMinutes: 0,
    });
    const blocked = yield* driver
      .collect(scoped(blockedConfig, "cal-no-oauth", "missing-scope"), null, budget)
      .pipe(Effect.flip);
    expect(blocked._tag).toBe("auth_failed");
    expect(opened.requests).toHaveLength(0);

    yield* Effect.gen(function* () {
      const accounts = yield* ExternalAccountRegistry;
      yield* accounts.create({
        accountId: "gcalmain",
        connectorKind: CALENDAR_GOOGLE_CONNECTOR_KIND,
        subject: "ada@example.com",
        scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
        authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
      });
      const begun = yield* accounts.beginAuthorization({
        accountId: "gcalmain",
        authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        clientId: "byo-client",
        redirectUri: "http://127.0.0.1/callback",
        scopes: [CALENDAR_GOOGLE_READONLY_SCOPE],
      });
      yield* accounts.completeAuthorization({
        accountId: "gcalmain",
        code: "code-1",
        state: begun.state,
      });
      const scopeKey = externalAccountCredentialScopeKey(
        CALENDAR_GOOGLE_CONNECTOR_KIND,
        "gcalmain",
      );
      const config = decodeConfig({
        access: "google",
        accountId: "gcalmain",
        pollIntervalSeconds: 900,
        reminderLeadMinutes: 0,
      });
      const scope = scoped(config, "cal-google", scopeKey);
      const first = yield* driver.collect(scope, null, budget);
      expect(first.coverageInterval.coverageMode).toBe("latest_snapshot");
      expect(first.facts).toHaveLength(1);
      expect(first.facts[0]?.summary.includes("<script")).toBe(false);
      expect(first.facts[0]?.summary.includes("@Bot")).toBe(false);
      const payload = first.facts[0]?.payload as {
        readonly trustTier?: string;
        readonly attendees?: ReadonlyArray<{ readonly name: string }>;
      };
      expect(payload.trustTier).toBe("external_untrusted");
      expect(payload.attendees?.[0]?.name).toBe("Ada");
      expect(opened.requests[0]?.headers.authorization).toBe("Bearer access-1");
      expect(opened.requests[0]?.url.includes("syncToken=")).toBe(false);
      const second = yield* driver.collect(scope, first.nextCursor, budget);
      expect(second.coverageInterval.coverageMode).toBe("full_catchup");
      expect(
        second.facts.some((fact) => {
          const body = fact.payload as { readonly factKind?: string };
          return body.factKind === "event_updated";
        }),
      ).toBe(true);
      expect(opened.requests.some((request) => request.url.includes("syncToken=sync-1"))).toBe(
        true,
      );
      const third = yield* driver.collect(scope, second.nextCursor, budget);
      expect(third.historyGap?.reason).toBe("calendar_sync_token_gone");
      expect(third.coverageInterval.coverageMode).toBe("latest_snapshot");
      expect(third.baselineSnapshot?.replacesPriorBaseline).toBe(true);
      expect(opened.requests.some((request) => request.url.includes("syncToken=sync-2"))).toBe(
        true,
      );
      expect(opened.requests.every((request) => request.method === "GET")).toBe(true);
      const seen = opened.requests.length;
      yield* accounts.revoke("gcalmain");
      const revoked = yield* driver.collect(scope, third.nextCursor, budget).pipe(Effect.flip);
      expect(revoked._tag).toBe("auth_failed");
      expect(opened.requests).toHaveLength(seen);
    }).pipe(Effect.provide(oauthRuntime()));
  }),
);

it.live("pulls CalDAV changes and rejects a doctype payload", () =>
  Effect.gen(function* () {
    const cert = NodeFS.readFileSync(
      new URL("../../host/connection/peer/fixtures/localhost-cert.pem", import.meta.url),
      "utf8",
    );
    const key = NodeFS.readFileSync(
      new URL("../../host/connection/peer/fixtures/localhost-key.pem", import.meta.url),
      "utf8",
    );
    // Trust only the fixture certificate for this test; never disable TLS verification.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const baseline = NodeTls.getCACertificates("default");
        NodeTls.setDefaultCACertificates([...baseline, cert]);
        return baseline;
      }),
      (baseline) => Effect.sync(() => NodeTls.setDefaultCACertificates(baseline)),
    );
    const refs: string[] = [];
    const withSyntheticResolver = Effect.provideService(SecretResolver, {
      read: (entries) =>
        Effect.sync(() =>
          entries.map((entry) => {
            refs.push(entry.provider + ":" + entry.reference);
            return "test-resolved-secret";
          }),
        ),
      invalidate: () => Effect.void,
      label: () => Effect.succeed("fixture"),
    });
    let ctag = "ctag-1";
    const syncRequests: string[] = [];
    const startMs = (yield* Clock.currentTimeMillis) + 2 * 86_400_000;
    const start = stamp(startMs);
    const end = stamp(startMs + 3_600_000);
    const ics = (summary: string) =>
      `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:dav-1\r\nDTSTART:${start}\r\nDTEND:${end}\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const opened = yield* listen(
      (request, response) => {
        const path = request.url ?? "/";
        if (path.startsWith("/evil")) {
          response.writeHead(200, { "content-type": "application/xml" });
          response.end(
            `<!DOCTYPE d [<!ENTITY x "y">]><d:multistatus xmlns:d="DAV:"></d:multistatus>`,
          );
          return;
        }
        if (request.method === "PROPFIND") {
          response.writeHead(207, { "content-type": "application/xml" });
          response.end(
            `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:response><d:href>/cal/</d:href><d:propstat><d:prop><cs:getctag>${ctag}</cs:getctag></d:prop></d:propstat></d:response></d:multistatus>`,
          );
          return;
        }
        if (request.method === "REPORT") {
          let body = "";
          request.setEncoding("utf8");
          request.on("data", (chunk: string) => {
            body += chunk;
          });
          request.on("end", () => {
            const token =
              syncRequests.length === 0 ? "<d:sync-token/>" : "<d:sync-token>sync-9</d:sync-token>";
            if (
              request.headers.depth !== "0" ||
              !body.includes(token) ||
              !body.includes("<d:sync-level>1</d:sync-level>")
            ) {
              response.writeHead(400);
              response.end();
              return;
            }
            syncRequests.push(token);
            response.writeHead(207, { "content-type": "application/xml" });
            response.end(
              `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/cal/event.ics</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:sync-token>sync-9</d:sync-token></d:multistatus>`,
            );
          });
          return;
        }
        response.writeHead(200, { "content-type": "text/calendar" });
        response.end(ics(ctag === "ctag-1" ? "First" : "Second"));
      },
      { key, cert },
    );
    const driver = makeCalendarObservationDriver({ permitLoopback: true });
    const config = decodeConfig({
      access: "caldav",
      calendarUrl: `${opened.origin}/cal/`,
      username: "ada",
      credential: { provider: "fixture", reference: "caldav/fixture" },
      pollIntervalSeconds: 900,
      reminderLeadMinutes: 0,
    });
    const scope = scoped(config, "cal-dav", "user:calendar");
    for (const untrusted of [
      { ...scope, config: { ...config, calendarUrl: opened.origin.replace("https:", "http:") } },
      { ...scope, config: { ...config, credential: "fixture-not-a-reference" } },
      { ...scope, config: { ...config, credential: { ...config.credential, excess: "fixture" } } },
    ]) {
      const failure = yield* driver
        .collect(untrusted, null, budget)
        .pipe(withSyntheticResolver, Effect.flip);
      expect(failure._tag).toBe("invalid_config");
    }
    expect(refs).toEqual([]);
    expect(opened.requests).toEqual([]);
    const first = yield* driver.collect(scope, null, budget).pipe(withSyntheticResolver);
    expect(refs.length).toBe(3);
    expect(refs.every((ref) => ref === "fixture:caldav/fixture")).toBe(true);
    expect(
      opened.requests.every(
        (req) =>
          req.headers.authorization ===
          "Basic " + Buffer.from("ada:test-resolved-secret", "utf8").toString("base64"),
      ),
    ).toBe(true);
    expect(JSON.stringify(first).includes("test-resolved-secret")).toBe(false);
    expect(first.facts[0]?.summary).toBe("First");
    expect(first.coverageInterval.coverageMode).toBe("latest_snapshot");
    const reports = () => opened.requests.filter((request) => request.method === "REPORT").length;
    expect(reports()).toBe(1);
    const second = yield* driver
      .collect(scope, first.nextCursor, budget)
      .pipe(withSyntheticResolver);
    expect(second.facts).toEqual([]);
    expect(reports()).toBe(1);
    ctag = "ctag-2";
    const third = yield* driver
      .collect(scope, second.nextCursor, budget)
      .pipe(withSyntheticResolver);
    expect(third.coverageInterval.coverageMode).toBe("full_catchup");
    expect(third.facts.some((fact) => fact.summary === "Second")).toBe(true);
    expect(syncRequests).toHaveLength(2);
    expect(
      opened.requests.every(
        (request) =>
          request.method === "GET" || request.method === "PROPFIND" || request.method === "REPORT",
      ),
    ).toBe(true);
    const evil = decodeConfig({
      access: "caldav",
      calendarUrl: `${opened.origin}/evil`,
      username: "ada",
      credential: { provider: "fixture", reference: "caldav/fixture" },
      pollIntervalSeconds: 900,
      reminderLeadMinutes: 0,
    });
    const rejected = yield* driver
      .collect(scoped(evil, "cal-evil", "user:calendar"), null, budget)
      .pipe(withSyntheticResolver, Effect.flip);
    expect(rejected._tag).toBe("transient_unavailable");
  }),
);

it.live("fetches an ICS feed once, dedupes it, and blocks private addresses", () =>
  Effect.gen(function* () {
    const startMs = (yield* Clock.currentTimeMillis) + 2 * 86_400_000;
    const start = stamp(startMs);
    const end = stamp(startMs + 3_600_000);
    const body = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ics-1\r\nDTSTART:${start}\r\nDTEND:${end}\r\nSUMMARY:Standup\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:ics-1\r\nDTSTART:${start}\r\nDTEND:${end}\r\nSUMMARY:Standup\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const opened = yield* listen((request, response) => {
      const path = request.url ?? "/";
      if (path.startsWith("/redirect")) {
        response.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" });
        response.end();
        return;
      }
      if (request.headers["if-none-match"] === '"ics-1"') {
        response.writeHead(304, { etag: '"ics-1"' });
        response.end();
        return;
      }
      response.writeHead(200, {
        "content-type": "text/calendar",
        etag: '"ics-1"',
        "last-modified": "Tue, 01 Dec 2026 00:00:00 GMT",
      });
      response.end(body);
    });
    const openDriver = makeCalendarObservationDriver({ permitLoopback: true });
    const closedDriver = makeCalendarObservationDriver();
    const config = decodeConfig({
      access: "ics",
      feedUrl: `${opened.origin}/calendar.ics`,
      pollIntervalSeconds: 900,
      reminderLeadMinutes: 0,
    });
    const first = yield* openDriver.collect(
      scoped(config, "cal-ics", "user:calendar"),
      null,
      budget,
    );
    expect(first.facts).toHaveLength(1);
    expect(first.facts[0]?.summary).toBe("Standup");
    const second = yield* openDriver.collect(
      scoped(config, "cal-ics", "user:calendar"),
      first.nextCursor,
      budget,
    );
    expect(second.facts).toEqual([]);
    expect(opened.requests.some((request) => request.headers["if-none-match"] === '"ics-1"')).toBe(
      true,
    );
    const seen = opened.requests.length;
    const blocked = yield* closedDriver
      .collect(scoped(config, "cal-closed", "user:calendar"), null, budget)
      .pipe(Effect.flip);
    expect(blocked._tag).toBe("invalid_config");
    expect(opened.requests).toHaveLength(seen);
    const metadata = yield* openDriver
      .collect(
        scoped(
          decodeConfig({
            access: "ics",
            feedUrl: "http://169.254.169.254/latest/meta-data",
            pollIntervalSeconds: 900,
            reminderLeadMinutes: 0,
          }),
          "cal-meta",
          "user:calendar",
        ),
        null,
        budget,
      )
      .pipe(Effect.flip);
    expect(metadata._tag).toBe("invalid_config");
    const privateAddress = yield* openDriver
      .collect(
        scoped(
          decodeConfig({
            access: "ics",
            feedUrl: "http://10.1.2.3/feed.ics",
            pollIntervalSeconds: 900,
            reminderLeadMinutes: 0,
          }),
          "cal-private",
          "user:calendar",
        ),
        null,
        budget,
      )
      .pipe(Effect.flip);
    expect(privateAddress._tag).toBe("invalid_config");
    const redirected = yield* openDriver
      .collect(
        scoped(
          decodeConfig({
            access: "ics",
            feedUrl: `${opened.origin}/redirect`,
            pollIntervalSeconds: 900,
            reminderLeadMinutes: 0,
          }),
          "cal-redirect",
          "user:calendar",
        ),
        null,
        budget,
      )
      .pipe(Effect.flip);
    expect(redirected._tag).toBe("invalid_config");
  }),
);
