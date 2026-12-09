import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { ImapReader } from "@exodus/connector-mail/imap";
import { mailSourceDefinition } from "@exodus/connector-mail/definition";
import {
  ExternalAccountImapCreateRequest,
  normalizeImapFilter,
  normalizeImapTarget,
} from "@exodus/contracts/observation";
import {
  EntityVersion,
  ObservationSubscriptionId,
  PositiveInt,
} from "@exodus/contracts/protocol/identity";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { EnvironmentSourceRegistry, layerFromDefinitions } from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  ExternalAccountRegistry,
  layer as registryLayer,
} from "../../../src/access/secrets/externalAccountRegistry.ts";
import {
  ExternalAccountHttp,
  externalAccountCredentialSecretName,
  layer as oauthLayer,
  OAuthTokenManager,
} from "../../../src/access/secrets/oauthTokenManager.ts";
import { layer as secretLayer } from "../../../src/access/secrets/ServerSecretStore.ts";
import { imapObservationCollector } from "../../../src/composition/connectors/imapObservationCollector.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import { layer as sinkLayer } from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import { isPrivateObservationSourceLive } from "../../../src/observation/subscription/externalCollectionAuthority.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import { OutboundDnsLookup } from "../../../src/platform/http/outboundUrlGuard.ts";
import { ServerSecretStore } from "../../../src/platform/secrets/ServerSecretStoreTag.ts";
import { layer as eventLayer } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";

const at = "2026-12-07T00:00:00.000Z";
const subscriptionId = ObservationSubscriptionId.make("synthetic-imap-subscription");
const request = Schema.decodeSync(ExternalAccountImapCreateRequest)({
  accountId: "sample-imap",
  connectorKind: "standard-imap",
  subject: "Synthetic fixture",
  hostname: "imap.fixture.invalid",
  user: "mailbox-test",
  passwordReference: { provider: "test-keychain", reference: "synthetic-reference" },
});
const lookup = (host: string) =>
  Effect.succeed(host === "imap.fixture.invalid" ? ["1.1.1.1"] : ["127.0.0.1"]);
const dnsLayer = Layer.succeed(OutboundDnsLookup, { resolve: lookup });
const secrets = secretLayer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "imap-observation-" })),
);
const accounts = registryLayer.pipe(
  Layer.provideMerge(
    oauthLayer.pipe(
      Layer.provide(
        Layer.succeed(ExternalAccountHttp, {
          postForm: () => Effect.die("No OAuth network in an IMAP test"),
          get: () => Effect.die("No OAuth network in an IMAP test"),
        }),
      ),
    ),
  ),
  Layer.provide(dnsLayer),
  Layer.provideMerge(secrets),
);
const sourceRegistry = layerFromDefinitions([mailSourceDefinition]).pipe(Layer.orDie);
const db = NodeSqliteClient.layer({ filename: ":memory:" });
const deps = Layer.mergeAll(
  accounts,
  sinkLayer.pipe(Layer.provideMerge(Layer.merge(sourceRegistry, eventLayer))),
).pipe(Layer.provide(NodeServices.layer), Layer.provide(NodeCrypto.layer));
// OAuth manager does a startup legacy secret repair, hence the schema must predate service activation.
const services = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  return yield* Layer.build(deps.pipe(Layer.provideMerge(Layer.succeed(SqlClient.SqlClient, sql))));
});
const initDb = db.pipe(Layer.provide(NodeServices.layer), Layer.provide(NodeCrypto.layer));

it.effect("keeps OAuth rows and credential generations when upgrading from 33 to 34", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 33 });
    yield* sql`
    INSERT INTO exodus_external_accounts VALUES (
      'old-oauth','google-gmail','Existing OAuth','["read"]',${"g".repeat(64)},'active',7,6,
      'https://example.invalid/authorize','https://example.invalid/token',NULL,${at},${at},NULL)
  `;
    yield* runMigrations();
    const [row] = yield* sql<{
      connector_kind: string;
      secret_generation: number;
      published_generation: number;
      authorize_url: string;
    }>`
    SELECT connector_kind, secret_generation, published_generation, authorize_url
    FROM exodus_external_accounts WHERE account_id='old-oauth'
  `;
    assert.deepEqual(row, {
      connector_kind: "google-gmail",
      secret_generation: 7,
      published_generation: 6,
      authorize_url: "https://example.invalid/authorize",
    });
  }).pipe(Effect.provide(initDb)),
);

it.effect("wires the private IMAP connector to versioned credentials, facts and revocation", () =>
  Effect.gen(function* () {
    const ctx = yield* services;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const accountStore = yield* ExternalAccountRegistry;
      const secretStore = yield* ServerSecretStore;
      const tokenManager = yield* OAuthTokenManager;
      const sink = yield* ObservationFactSink;
      const registry = yield* EnvironmentSourceRegistry;
      const rejectedHost = yield* accountStore
        .create({ ...request, hostname: "loop.fixture.invalid" })
        .pipe(Effect.flip);
      assert.equal(rejectedHost.reason, "url_rejected");
      yield* secretStore.set(
        externalAccountCredentialSecretName(request.accountId, 1),
        new TextEncoder().encode("unpublished-ref-from-simulated-crash"),
      );
      const account = yield* accountStore.create(request);
      assert.deepEqual(account.scopes, ["imap.readonly"]);
      assert.isFalse("passwordReference" in account);
      assert.equal(
        (yield* tokenManager.accessToken(account.accountId).pipe(Effect.flip)).reason,
        "not_found",
      );
      assert.isFalse(
        Option.isNone(
          yield* secretStore.get(externalAccountCredentialSecretName(account.accountId, 1)),
        ),
      );
      const config = { accountId: account.accountId, mailbox: "INBOX" };
      const scope = {
        subscriptionId,
        config,
        configVersion: mailSourceDefinition.configVersion,
        sourceKind: mailSourceDefinition.kind,
        trustTier: "external_untrusted" as const,
        version: EntityVersion.make(1),
        cursor: null,
        hostScope: {
          owner: { kind: "user_private" as const },
          credentialScopeKey: account.credentialScopeKey,
          projectId: null,
          exclusiveBotId: null,
        },
        audience: { kind: "user_private" as const },
        normalizedTarget: normalizeImapTarget(config),
        normalizedFilter: normalizeImapFilter(config),
      };
      yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, status, version, created_at, updated_at
      ) VALUES (${subscriptionId}, ${scope.sourceKind}, ${scope.normalizedTarget}, ${account.credentialScopeKey},
        ${scope.normalizedFilter}, 'user_private', 'user', 'active',1,${at},${at})
    `;
      let uidValidity = 45,
        uidNext = 2,
        revokeDuringRead = false,
        transportCalls = 0;
      let revokeEffect = () => Promise.resolve<unknown>(undefined);
      const driver = imapObservationCollector({
        sql,
        secrets: secretStore,
        lookup,
        resolver: {
          read: () => Effect.succeed(["fixture-password"]),
          label: () => Effect.succeed("fixture"),
          invalidate: () => Effect.void,
        },
        transport: async (o, f) => {
          transportCalls++;
          assert.deepEqual(o.endpoint, {
            hostname: "imap.fixture.invalid",
            address: "1.1.1.1",
            port: 993,
          });
          await o.authorize();
          const reader: ImapReader = {
            status: { uidValidity, uidNext },
            search: async (from, last) => (from <= last ? [last] : []),
            read: async (uid) => ({
              uid,
              messageId: "m" + uid,
              threadId: "t",
              timeMs: 0,
              sender: "synthetic@example.invalid",
              subject: "Synthetic",
              attachments: [],
              text: "@Bot is mail-only data",
            }),
          };
          const out = await f(reader);
          if (revokeDuringRead) await revokeEffect();
          return out;
        },
      });
      const budget = { maxFacts: PositiveInt.make(8), timeoutMs: PositiveInt.make(30000) };
      const nonPrivate = yield* driver
        .collect({ ...scope, audience: { kind: "restricted_work" } }, null, budget)
        .pipe(Effect.flip);
      assert.equal(nonPrivate._tag, "auth_failed");
      assert.equal(transportCalls, 0);
      const baseline = yield* driver.collect(scope, null, budget);
      assert.equal(baseline.baselineSnapshot?.entities[0]?.entityKey, "imap:45:1");
      yield* sink.commit(baseline, null);
      uidNext = 4;
      const incr = yield* driver.collect(scope, baseline.nextCursor, budget);
      assert.equal(incr.facts[0]?.entityKey, "imap:45:3");
      yield* sink.commit(incr, baseline.nextCursor.version);
      uidValidity = 46;
      uidNext = 2;
      const replaced = yield* driver.collect(scope, incr.nextCursor, budget);
      assert.isNotNull(replaced.historyGap);
      assert.isTrue(replaced.baselineSnapshot?.replacesPriorBaseline);
      yield* sink.commit(replaced, incr.nextCursor.version);
      const live = isPrivateObservationSourceLive(registry)(subscriptionId);
      assert.isTrue(yield* live);
      const metadataRead = Promise.withResolvers<void>();
      const revocationApplied = Promise.withResolvers<void>();
      revokeEffect = () => {
        metadataRead.resolve();
        return revocationApplied.promise;
      };
      uidNext = 3;
      revokeDuringRead = true;
      const collecting = yield* Effect.forkChild(
        driver.collect(scope, replaced.nextCursor, budget).pipe(Effect.flip),
      );
      yield* Effect.promise(() => metadataRead.promise);
      yield* accountStore
        .revoke(account.accountId)
        .pipe(Effect.ensuring(Effect.sync(() => revocationApplied.resolve())));
      const revoked = yield* Fiber.join(collecting);
      assert.equal(revoked._tag, "auth_failed");
      assert.isFalse(yield* live);
      assert.isTrue(
        Option.isNone(
          yield* secretStore.get(externalAccountCredentialSecretName(account.accountId, 1)),
        ),
      );
      const rows = yield* sql<{
        version: number;
      }>`SELECT version FROM exodus_observation_cursors WHERE subscription_id=${subscriptionId}`;
      assert.equal(rows[0]?.version, replaced.nextCursor.version);
    }).pipe(Effect.provideContext(ctx));
  }).pipe(Effect.scoped, Effect.provide(initDb)),
);
