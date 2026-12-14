import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAdministrativeClientScopes,
  AuthEnvironmentScopes,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type {
  InboxNotificationArchiveTarget,
  InboxNotificationReference,
} from "@exodus/contracts/observation";
import {
  EntityVersion,
  NonNegativeInt,
  ObservationDeliveryId,
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import {
  EXODUS_INBOX_NOTIFICATION_METHODS as methods,
  InboxNotificationArchiveRpcGroup,
  RpcScopeAuthorization,
} from "@exodus/contracts/protocol/rpc";
import { currentDesktopBootstrapToken } from "@exodus/shared/desktopBootstrapToken";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../../../src/access/session/EnvironmentAuth.ts";
import * as RpcAuthorization from "../../../src/access/session/RpcAuthorization.ts";
import * as SessionStore from "../../../src/access/session/store/SessionStore.ts";
import * as ServerSecretStore from "../../../src/access/secrets/ServerSecretStore.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as ServerEnvironment from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import {
  listInboxNotificationArchive,
  setInboxNotificationArchived,
} from "../../../src/observation/awareness/inboxNotificationArchive.ts";
import { readSnapshotInTx } from "../../../src/observation/awareness/observationProjectionRows.ts";
import {
  createSubscriptionInTx,
  readCursorInTx,
  recordObservationFactInTx,
} from "../../../src/observation/truth/observationStore.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { makeInboxNotificationArchiveHandlers } from "../../../src/transport/ws/handlers/observationQueryHandlers.ts";

const desktop = { mode: "desktop", host: "127.0.0.1" } as const;
const desktopSecret = "local-inbox-archive-test-secret";
const epoch = Date.parse("2026-12-14T02:00:00.000Z");
const time = (offsetMs = 0) => DateTime.formatIso(DateTime.makeUnsafe(epoch + offsetMs));
const metadata = { deviceType: "desktop", label: "Exodus Desktop" } as const;
const unavailable = { kind: "unavailable" } as const;
const archivedList = { kind: "archived" } as const;
const group = InboxNotificationArchiveRpcGroup.middleware(RpcScopeAuthorization);

const layerConfig = (stateDir?: string) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) => ({
      ...config,
      ...desktop,
      desktopBootstrapSecret: desktopSecret,
    })),
  ).pipe(
    Layer.provide(
      ServerConfig.layerTest(
        process.cwd(),
        stateDir ?? { prefix: "exodus-inbox-archive-profile-" },
      ),
    ),
  );

const makeRuntime = (
  database:
    | typeof Sqlite.layerMemory
    | ReturnType<typeof Sqlite.layerFromPath> = Sqlite.layerMemory,
  stateDir?: string,
) =>
  EnvironmentAuth.layer.pipe(
    Layer.provideMerge(OrchestrationEventStore.layer),
    Layer.provideMerge(database),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provideMerge(layerConfig(stateDir)),
  );

const request = (pathname: string, headers?: Record<string, string>) =>
  HttpServerRequest.fromWeb(
    new Request(`http://127.0.0.1:13773${pathname}`, headers === undefined ? {} : { headers }),
  );

const bootstrapCredential = Effect.flatMap(DateTime.now, (now) =>
  currentDesktopBootstrapToken(desktopSecret, now.epochMilliseconds).pipe(
    Effect.provide(NodeCrypto.layerMac),
  ),
);

const viaRpcTicket = Effect.fn("InboxArchiveTest.viaRpcTicket")(function* (accessToken: string) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(
    request("/api/auth/session", { authorization: `Bearer ${accessToken}` }),
  );
  const ticket = yield* auth.issueWebSocketTicket(session, { use: "rpc" });
  return yield* auth.authenticateWebSocketUpgrade(
    request(`/ws?${new URLSearchParams({ wsTicket: Redacted.value(ticket.ticket) })}`),
    "rpc",
  );
});

const desktopToken = Effect.fn("InboxArchiveTest.desktopToken")(function* (
  scopes?: ReadonlyArray<(typeof AuthAdministrativeClientScopes)[number]>,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const token = yield* auth.exchangeBootstrapCredentialForAccessToken(
    yield* bootstrapCredential,
    scopes,
    metadata,
  );
  return token.access_token;
});

const newDesktopSession = Effect.flatMap(desktopToken(), viaRpcTicket);
const ownerClient = Effect.fn("InboxArchiveTest.ownerClient")(function* (
  session: EnvironmentAuth.AuthenticatedSession,
) {
  const handlers = yield* makeInboxNotificationArchiveHandlers(Effect.succeed(session));
  return yield* RpcTest.makeClient(group).pipe(
    Effect.provide(Layer.merge(group.toLayer(handlers), RpcAuthorization.layer(session.scopes))),
  );
});

const seedSubscription = (id: string, options?: { sourceKind?: string; projectId?: ProjectId }) =>
  createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: options?.sourceKind ?? "webhook",
    targetKey: id,
    credentialScopeKey: "local-test",
    filterDigest: "all",
    ownerKind: options?.projectId === undefined ? "user_private" : "project",
    ownerId: options?.projectId ?? "user",
    projectId: options?.projectId ?? null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: time(),
    updatedAt: time(),
  });

const pushNotice = Effect.fn("InboxArchiveTest.pushNotice")(function* (
  subscription: Pick<
    Effect.Success<ReturnType<typeof seedSubscription>>,
    "subscriptionId" | "version"
  >,
  index: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const occurredAt = time(index + 1);
  const cursor = yield* readCursorInTx(subscription.subscriptionId);
  const record = yield* recordObservationFactInTx({
    subscriptionId: subscription.subscriptionId,
    expectedSubscriptionVersion: subscription.version,
    dedupeKey: `notice-${index}`,
    occurredAt,
    receivedAt: occurredAt,
    relayReceivedAt: null,
    summaryTitle: "Synthetic sample original title",
    payload: { details: "Synthetic raw body must never appear in the archive" },
    createdAt: occurredAt,
    cursor: {
      expectedVersion: cursor?.version ?? null,
      cursorValue: `cursor-${index}`,
      coverageMode: "latest_snapshot",
      coveredFromAt: occurredAt,
      coveredThroughAt: occurredAt,
      gapReason: null,
      lastSyncAt: occurredAt,
    },
    notificationView: true,
  });
  const [delivery] = yield* sql<{ deliveryId: string }>`
    SELECT delivery_id AS deliveryId FROM exodus_observation_deliveries
    WHERE coalesce_key = ${record.event.eventId}
  `;
  if (!delivery) return yield* Effect.die("Host did not emit a notification_view delivery");
  return {
    deliveryId: ObservationDeliveryId.make(delivery.deliveryId),
    eventId: record.event.eventId,
    sourceRef: record.event.sourceRef,
    collectionGeneration: PositiveInt.make(1),
  } satisfies InboxNotificationArchiveTarget;
});

const reference = (target: InboxNotificationArchiveTarget): InboxNotificationReference => ({
  deliveryId: target.deliveryId,
  eventId: target.eventId,
  sourceRef: target.sourceRef,
});
const visible = (...targets: ReadonlyArray<InboxNotificationArchiveTarget>) =>
  ({
    kind: "visible",
    targets: targets.map(reference),
  }) as const;
const mark = (
  target: InboxNotificationArchiveTarget,
  archived = true,
  expectedVersion: EntityVersion | null = null,
) => ({ target, archived, expectedVersion });

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layer))("owner notification archive", (it) => {
  it.effect(
    "routes real desktop bootstrap through WS auth and typed RPC; keeps other verified origins out",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(epoch);
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const target = yield* pushNotice(yield* seedSubscription("local-notifications"), 1);
        const narrowed = yield* viaRpcTicket(yield* desktopToken([AuthOrchestrationReadScope]));
        const narrowedClient = yield* ownerClient(narrowed);
        expect(yield* narrowedClient[methods.list](visible(target))).toEqual(unavailable);
        expect(
          (yield* narrowedClient[methods.setArchived](mark(target)).pipe(Effect.flip))._tag,
        ).toBe("EnvironmentAuthorizationError");
        const accessToken = yield* desktopToken();
        const owner = yield* viaRpcTicket(accessToken);
        expect(owner.subject).toBe("desktop-bootstrap");
        const ownerRpc = yield* ownerClient(owner);

        const cli = yield* auth.issueSession({
          subject: owner.subject,
          scopes: owner.scopes,
          label: metadata.label,
        });
        const forged = yield* ownerClient(yield* viaRpcTicket(cli.token));
        const pairing = yield* auth.issuePairingCredential({
          scopes: [...AuthAdministrativeClientScopes],
        });
        const pairAccess = yield* auth.exchangeBootstrapCredentialForAccessToken(
          pairing.credential,
          undefined,
          metadata,
        );
        const paired = yield* ownerClient(yield* viaRpcTicket(pairAccess.access_token));
        const cookie = yield* auth.createBrowserSession(yield* bootstrapCredential, metadata);
        const sessionStore = yield* SessionStore.SessionStore;
        const cookieSession = yield* auth.authenticateHttpRequest(
          request("/api/auth/session", {
            cookie: `${cookie.cookieName ?? sessionStore.cookieName}=${cookie.sessionToken}`,
          }),
        );
        expect(cookieSession.subject).toBe(owner.subject);
        const cookieRpc = yield* ownerClient(cookieSession);
        for (const nonDesktop of [forged, paired, cookieRpc]) {
          expect(yield* nonDesktop[methods.list](visible(target))).toEqual(unavailable);
          expect(yield* nonDesktop[methods.list](archivedList)).toEqual(unavailable);
          expect(yield* nonDesktop[methods.setArchived](mark(target))).toEqual(unavailable);
        }
        const bearerRenewal = yield* auth
          .renewAccessToken(accessToken, "test-proof-key", Effect.void)
          .pipe(Effect.flip);
        expect(bearerRenewal._tag).toBe("ServerAuthInvalidCredentialError");

        const before = yield* ownerRpc[methods.list](visible(target));
        expect(before).toMatchObject({
          kind: "visible",
          entries: [{ target, version: null, archivedAt: null }],
        });
        expect(
          yield* listInboxNotificationArchive({ ...desktop, host: "0.0.0.0" }, owner, archivedList),
        ).toEqual(unavailable);
        expect(
          yield* listInboxNotificationArchive({ ...desktop, mode: "web" }, owner, archivedList),
        ).toEqual(unavailable);
        expect(
          yield* listInboxNotificationArchive({ ...desktop, host: undefined }, owner, archivedList),
        ).toEqual(unavailable);
        expect(yield* ownerRpc[methods.setArchived](mark(target))).toMatchObject({
          kind: "ok",
          entry: { target, version: 1 },
        });

        const reopenedSession = yield* newDesktopSession;
        const reopened = yield* ownerClient(reopenedSession);
        expect(yield* ownerRpc[methods.list](archivedList)).toEqual(unavailable);
        expect(
          yield* ownerRpc[methods.setArchived](mark(target, false, EntityVersion.make(1))),
        ).toEqual(unavailable);
        expect(yield* reopened[methods.list](archivedList)).toMatchObject({
          kind: "archived",
          entries: [{ target, version: 1 }],
        });
        expect(yield* forged[methods.list](archivedList)).toEqual(unavailable);
        expect(yield* paired[methods.list](archivedList)).toEqual(unavailable);
        expect(yield* cookieRpc[methods.list](archivedList)).toEqual(unavailable);
        expect(yield* auth.revokeSession(reopenedSession.sessionId)).toBe(true);
        expect(yield* reopened[methods.list](archivedList)).toEqual(unavailable);
        expect(
          yield* reopened[methods.setArchived](mark(target, false, EntityVersion.make(1))),
        ).toEqual(unavailable);
      }).pipe(Effect.provide(makeRuntime())),
  );

  it.effect(
    "uses exact event/source/generation, redacts private items, and rejects stale or ineligible receipts without updating source",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(epoch);
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* newDesktopSession;
        const active = yield* seedSubscription("eligible");
        const target = yield* pushNotice(active, 1);
        const other = yield* pushNotice(active, 2);
        const external = yield* pushNotice(
          yield* seedSubscription("private-gmail", { sourceKind: "external.gmail" }),
          3,
        );
        const transient = yield* pushNotice(yield* seedSubscription("pending"), 4);
        yield* sql`UPDATE exodus_observation_deliveries SET status = 'pending' WHERE delivery_id = ${transient.deliveryId}`;
        const baseline = yield* pushNotice(yield* seedSubscription("baseline"), 5);
        yield* sql`UPDATE exodus_observation_events SET is_baseline = 1 WHERE event_id = ${baseline.eventId}`;
        const wrongEvent = { ...target, eventId: other.eventId };
        const wrongSource = { ...target, sourceRef: other.sourceRef };
        const wrongRevision = {
          ...target,
          sourceRef: { ...target.sourceRef, revision: Revision.make(2) },
        };
        const wrongGeneration = { ...target, collectionGeneration: PositiveInt.make(2) };
        const listed = yield* listInboxNotificationArchive(
          desktop,
          owner,
          visible(target, wrongEvent, wrongSource, wrongRevision, external, transient, baseline),
        );
        expect(listed).toEqual({
          kind: "visible",
          entries: [
            {
              target,
              version: null,
              archivedAt: null,
              summaryTitle: "Private observation event",
              occurredAt: time(2),
              subscriptionId: active.subscriptionId,
            },
          ],
          nextCursor: null,
        });
        for (const rejected of [
          wrongEvent,
          wrongSource,
          wrongRevision,
          wrongGeneration,
          external,
          transient,
          baseline,
        ]) {
          expect(yield* setInboxNotificationArchived(desktop, owner, mark(rejected))).toEqual({
            kind: "not_found",
          });
        }

        const businessState = Effect.all([
          sql`SELECT * FROM exodus_observation_deliveries WHERE delivery_id = ${target.deliveryId}`,
          sql`SELECT * FROM exodus_observation_events WHERE event_id = ${target.eventId}`,
          sql`SELECT * FROM exodus_source_refs WHERE source_id = ${target.sourceRef.sourceId}`,
          sql`SELECT * FROM exodus_observation_subscriptions WHERE subscription_id = ${active.subscriptionId}`,
        ]);
        const before = yield* businessState;
        const first = yield* setInboxNotificationArchived(desktop, owner, mark(target));
        expect(first).toMatchObject({
          kind: "ok",
          entry: { target, version: 1, archivedAt: time() },
        });
        yield* TestClock.setTime(epoch + 1000);
        expect(yield* setInboxNotificationArchived(desktop, owner, mark(target))).toEqual(first);
        expect(
          yield* setInboxNotificationArchived(desktop, owner, mark(target, false)),
        ).toMatchObject({ kind: "version_conflict", entry: { version: 1 } });
        const restored = yield* setInboxNotificationArchived(
          desktop,
          owner,
          mark(target, false, EntityVersion.make(1)),
        );
        expect(restored).toMatchObject({
          kind: "ok",
          entry: { target, version: 2, archivedAt: null },
        });
        expect(
          yield* setInboxNotificationArchived(
            desktop,
            owner,
            mark(target, false, EntityVersion.make(1)),
          ),
        ).toEqual(restored);
        expect(yield* setInboxNotificationArchived(desktop, owner, mark(target))).toMatchObject({
          kind: "version_conflict",
          entry: { version: 2 },
        });
        expect(yield* businessState).toEqual(before);
        expect(yield* listInboxNotificationArchive(desktop, owner, archivedList)).toEqual({
          kind: "archived",
          entries: [],
          nextCursor: null,
        });

        // Scope changes invalidate an old exact receipt even though the event and delivery remain.
        expect(
          yield* setInboxNotificationArchived(
            desktop,
            owner,
            mark(target, true, EntityVersion.make(2)),
          ),
        ).toMatchObject({ kind: "ok" });
        yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = collection_generation + 1 WHERE subscription_id = ${active.subscriptionId}`;
        expect(yield* listInboxNotificationArchive(desktop, owner, visible(target))).toEqual({
          kind: "visible",
          entries: [],
          nextCursor: null,
        });
        expect(yield* listInboxNotificationArchive(desktop, owner, archivedList)).toEqual({
          kind: "archived",
          entries: [],
          nextCursor: null,
        });
        expect(
          yield* setInboxNotificationArchived(
            desktop,
            owner,
            mark(target, false, EntityVersion.make(3)),
          ),
        ).toEqual({ kind: "not_found" });
      }).pipe(Effect.provide(makeRuntime())),
  );

  it.effect(
    "archives a project notification without granting access to a revised source or a removed project",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(epoch);
        const sql = yield* SqlClient.SqlClient;
        const owner = yield* newDesktopSession;
        const projectId = ProjectId.make("inbox-test-project");
        yield* sql`
          INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
          VALUES (${projectId}, 'Inbox test project', '/virtual/inbox-test-project', '[]', ${time()}, ${time()})
        `;
        const sub = yield* seedSubscription("project-notification", {
          projectId,
          sourceKind: "builtin.issue",
        });
        const main = yield* pushNotice(sub, 1);
        const next = yield* pushNotice(sub, 2);
        const result = yield* listInboxNotificationArchive(desktop, owner, visible(main, next));
        expect(result).toMatchObject({
          kind: "visible",
          entries: [
            { summaryTitle: "Synthetic sample original title" },
            { summaryTitle: "Synthetic sample original title" },
          ],
        });
        for (const target of [main, next]) {
          expect(yield* setInboxNotificationArchived(desktop, owner, mark(target))).toMatchObject({
            kind: "ok",
          });
        }
        yield* sql`UPDATE exodus_source_refs SET revision = revision + 1 WHERE source_id = ${main.sourceRef.sourceId}`;
        expect(yield* listInboxNotificationArchive(desktop, owner, archivedList)).toMatchObject({
          kind: "archived",
          entries: [{ target: next }],
        });
        expect(
          yield* setInboxNotificationArchived(
            desktop,
            owner,
            mark(main, false, EntityVersion.make(1)),
          ),
        ).toEqual({ kind: "not_found" });
        yield* sql`UPDATE projection_projects SET deleted_at = ${time()} WHERE project_id = ${projectId}`;
        expect(yield* listInboxNotificationArchive(desktop, owner, archivedList)).toEqual({
          kind: "archived",
          entries: [],
          nextCursor: null,
        });
        expect(
          yield* setInboxNotificationArchived(
            desktop,
            owner,
            mark(next, false, EntityVersion.make(1)),
          ),
        ).toEqual({ kind: "not_found" });
      }).pipe(Effect.provide(makeRuntime())),
  );

  it.effect(
    "keeps an archive outside the real 128-row snapshot after SQLite close and reopen",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(epoch);
        const fs = yield* FileSystem.FileSystem;
        const paths = yield* Path.Path;
        const stateDir = yield* fs.makeTempDirectoryScoped({
          prefix: "exodus-inbox-archive-reopen-",
        });
        const runtime = makeRuntime(
          Sqlite.layerFromPath(paths.join(stateDir, "inbox.sqlite")),
          stateDir,
        );
        const [first, second] = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const owner = yield* newDesktopSession;
          const notices = yield* seedSubscription("archive-window");
          const first = yield* pushNotice(notices, 1);
          const second = yield* pushNotice(notices, 2);
          for (const target of [first, second]) {
            expect(yield* setInboxNotificationArchived(desktop, owner, mark(target))).toMatchObject(
              { kind: "ok" },
            );
          }
          yield* Effect.forEach(
            Array.from({ length: 130 }, (_, n) => n + 3),
            (index) => pushNotice(notices, index),
            { discard: true },
          );
          const snapshot = yield* readSnapshotInTx(
            sql,
            {},
            ProjectionCursor.make({ streamId: "inbox-test", sequence: NonNegativeInt.make(0) }),
          );
          expect(snapshot.deliveries).toHaveLength(128);
          expect(snapshot.deliveries.map((delivery) => delivery.deliveryId)).not.toContain(
            first.deliveryId,
          );
          expect(snapshot.deliveries.map((delivery) => delivery.deliveryId)).not.toContain(
            second.deliveryId,
          );
          return [first, second] as const;
        }).pipe(Effect.provide(runtime), Effect.scoped);

        yield* Effect.gen(function* () {
          const owner = yield* newDesktopSession;
          const list = (after?: string) =>
            listInboxNotificationArchive(desktop, owner, {
              kind: "archived",
              limit: PositiveInt.make(1),
              ...(after === undefined ? {} : { after }),
            });
          const page1 = yield* list();
          if (page1.kind !== "archived" || page1.nextCursor === null)
            return yield* Effect.die("Expected first durable archive page");
          const page2 = yield* list(page1.nextCursor);
          if (page2.kind !== "archived")
            return yield* Effect.die("Expected second durable archive page");
          expect(page1.entries).toHaveLength(1);
          expect(page2.entries).toHaveLength(1);
          expect(page2.nextCursor).toBeNull();
          expect(
            new Set([...page1.entries, ...page2.entries].map((entry) => entry.target.deliveryId)),
          ).toEqual(new Set([first.deliveryId, second.deliveryId]));
          expect(yield* list("not a cursor")).toEqual({ kind: "invalid_cursor" });
          expect(
            yield* setInboxNotificationArchived(
              desktop,
              owner,
              mark(first, false, EntityVersion.make(1)),
            ),
          ).toMatchObject({ kind: "ok", entry: { archivedAt: null, version: 2 } });
          expect(yield* list()).toMatchObject({
            kind: "archived",
            entries: [{ target: second }],
            nextCursor: null,
          });
        }).pipe(Effect.provide(runtime), Effect.scoped);
      }),
  );

  it.effect("preserves migration-5 rows without guessing who owns an old session", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 5 });
      const encodeScopes = Schema.encodeEffect(Schema.fromJsonString(AuthEnvironmentScopes));
      const scopes = yield* encodeScopes(AuthAdministrativeClientScopes);
      yield* sql`
        INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
        VALUES ('old-session', 'desktop-bootstrap', ${scopes}, 'bearer-access-token', ${time()}, ${time(60_000)})
      `;
      yield* runMigrations();
      const rows = yield* sql`
        SELECT session_id AS sessionId, desktop_bootstrap_attested AS ownerAttested
        FROM auth_sessions
      `;
      expect(rows).toEqual([{ sessionId: "old-session", ownerAttested: 0 }]);
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
