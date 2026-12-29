import { expect, it } from "@effect/vitest";
import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  mailSourceDefinition,
  normalizeMailFilter,
} from "@exodus/connector-mail/definition";
import type { GmailExchange } from "@exodus/connector-mail/gmail-sync";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { externalAccountCredentialScopeKey } from "../../../src/access/secrets/oauthTokenManager.ts";
import { drainAutomationFeed } from "../../../src/automation/delivery/automationFeedConsumer.ts";
import { collectConnectorBatch } from "../../../src/composition/connectors/collectConnectorBatch.ts";
import { gmailObservationCollector } from "../../../src/composition/connectors/gmailObservationCollector.ts";
import * as Sink from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import {
  layer as observationFeed,
  readObservationLedgerCursor,
} from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  ObservationProcessGeneration,
  readSubscriptionInTx,
} from "../../../src/observation/truth/observationStore.ts";
import { observedAt, seedPrivateWorkflowRule } from "../truth/observationLedger.testkit.ts";

const cfg = { accountId: "synthetic-mail", label: "INBOX" };
const credentialScopeKey = externalAccountCredentialScopeKey(GMAIL_CONNECTOR_KIND, cfg.accountId);
const scope = Schema.decodeSync(ScopedObservationSubscription)({
  subscriptionId: "mail-fixture",
  hostScope: {
    owner: { kind: "user_private" },
    credentialScopeKey,
    projectId: null,
    exclusiveBotId: null,
  },
  audience: { kind: "user_private" },
  sourceKind: mailSourceDefinition.kind,
  trustTier: mailSourceDefinition.trustTier,
  configVersion: mailSourceDefinition.configVersion,
  config: cfg,
  normalizedTarget: "gmail:synthetic-mail",
  normalizedFilter: normalizeMailFilter(cfg),
  version: 1,
  cursor: null,
});
const ledger = Layer.merge(Sink.layer, observationFeed).pipe(
  Layer.provide(OrchestrationEventStore.layer),
  Layer.provide(layerFromDefinitions([mailSourceDefinition])),
  Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(layerSqliteMigrator))),
);
const budget = { maxFacts: PositiveInt.make(64), timeoutMs: PositiveInt.make(30_000) };

const seedMailbox = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES (
      ${scope.subscriptionId}, ${scope.sourceKind}, ${scope.normalizedTarget}, ${credentialScopeKey},
      ${scope.normalizedFilter}, 'user_private', 'user', 'active', 1, ${observedAt}, ${observedAt}
    )
  `;
});

const activeMailbox = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* seedMailbox;
  yield* sql`
    INSERT INTO exodus_external_accounts (
      account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
      secret_generation, published_generation, authorize_url, token_url, created_at, updated_at
    ) VALUES (${cfg.accountId}, ${GMAIL_CONNECTOR_KIND}, 'synthetic',
      ${JSON.stringify([GMAIL_READONLY_SCOPE])}, ${credentialScopeKey}, 'active',
      1, 1, 'https://unused.invalid/authorize', 'https://unused.invalid/token', ${observedAt}, ${observedAt})
  `;
  const sub = yield* readSubscriptionInTx(scope.subscriptionId);
  if (!sub) return yield* Effect.die("missing mailbox fixture");
  return sub;
});

it.effect("discards a complete Gmail batch if a new grant is published before commit", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sub = yield* activeMailbox;
    const driver = gmailObservationCollector((_cfg, _scope, op) => {
      const body =
        op.kind === "profile"
          ? { historyId: "10" }
          : op.kind === "list"
            ? {}
            : op.kind === "history"
              ? {
                  historyId: "11",
                  history: [{ id: "11", messagesAdded: [{ message: { id: "arrival" } }] }],
                }
              : { id: op.id, threadId: "t", labelIds: ["INBOX"], payload: { headers: [] } };
      return Effect.succeed({ status: 200, body });
    });
    yield* collectConnectorBatch(sub, null, driver, cfg);
    const cursor = yield* readObservationLedgerCursor(scope.subscriptionId);
    expect(cursor?.version).toBe(1);
    const rotating: typeof driver = {
      ...driver,
      collect: (...args) =>
        driver.collect(...args).pipe(
          Effect.tap((batch) => {
            expect(batch.facts).toHaveLength(1);
            return sql`UPDATE exodus_external_accounts SET secret_generation = 3, published_generation = 3
              WHERE account_id = ${cfg.accountId}`.pipe(Effect.orDie);
          }),
        ),
    };
    yield* collectConnectorBatch(sub, cursor, rotating, cfg);
    expect(yield* readObservationLedgerCursor(scope.subscriptionId)).toEqual(cursor);
    const events = sql`SELECT dedupe_key FROM exodus_observation_events
      WHERE subscription_id = ${scope.subscriptionId} AND is_baseline = 0`;
    expect(yield* events).toEqual([]);
    yield* collectConnectorBatch(sub, cursor, driver, cfg);
    expect(yield* events).toEqual([{ dedupe_key: "gmail-history:11:arrival" }]);
  }).pipe(Effect.provide(ledger)),
);

it.effect.each(["restart", "reauthorization"] as const)(
  "records the first live arrival once and suppresses work and notices across %s pages and revocation",
  (interruption) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(observedAt));
      const sql = yield* SqlClient.SqlClient;
      const sub = yield* activeMailbox;
      yield* seedPrivateWorkflowRule(scope.subscriptionId, "mail-rule", observedAt);
      const driver = gmailObservationCollector((_cfg, _scope, op) =>
        Effect.gen(function* () {
          const ok = (body: unknown) => ({ status: 200 as const, body });
          if (op.kind === "profile") return ok({ historyId: "10" });
          if (op.kind === "list") return ok({ messages: [{ id: "earlier" }] });
          if (op.kind === "history") {
            const id = op.page === "next" ? "13" : String(Number(op.start) + 1);
            return ok({
              historyId: id === "12" ? "13" : id,
              ...(id === "12" ? { nextPageToken: "next" } : {}),
              history: [{ id, messagesAdded: [{ message: { id: "m" + id } }] }],
            });
          }
          if (op.id === "m15") {
            yield* sql`UPDATE exodus_external_accounts SET status='revoked', revoked_at=${observedAt},
            secret_generation=secret_generation+1, published_generation=NULL WHERE account_id=${cfg.accountId}`.pipe(
              Effect.orDie,
            );
          }
          return ok({ id: op.id, threadId: "t", labelIds: ["INBOX"], payload: { headers: [] } });
        }),
      );
      const poll = Effect.gen(function* () {
        const cursor = yield* readObservationLedgerCursor(scope.subscriptionId);
        yield* collectConnectorBatch(sub, cursor, driver, cfg);
        yield* drainAutomationFeed();
      });
      const deliveries = sql`
      SELECT e.dedupe_key AS key, d.channel, d.status FROM exodus_observation_deliveries d
      JOIN json_each(d.event_ids_json) ids JOIN exodus_observation_events e ON e.event_id=ids.value
      WHERE d.subscription_id=${scope.subscriptionId} ORDER BY d.rowid
    `;
      yield* poll;
      expect(yield* deliveries).toEqual([]);
      // A new OAuth attempt alone leaves the previous grant in service.
      yield* sql`UPDATE exodus_external_accounts SET secret_generation=2 WHERE account_id=${cfg.accountId}`;
      yield* poll;
      expect(yield* deliveries).toEqual([
        { key: "gmail-history:11:m11", channel: "notification_view", status: "delivered" },
        { key: "gmail-history:11:m11", channel: "deterministic_execution", status: "pending" },
      ]);
      expect(
        yield* sql`
        SELECT e.dedupe_key AS key FROM exodus_observation_deliveries d
        JOIN exodus_observation_events e ON e.event_id = d.coalesce_key
          AND e.subscription_id = d.subscription_id
          AND d.event_ids_json ->> '$[0]' = e.event_id
          AND d.source_refs_json ->> '$[0].sourceId' = e.source_id
          AND d.source_refs_json ->> '$[0].revision' = e.source_revision
        WHERE d.subscription_id=${scope.subscriptionId} AND d.channel='notification_view'
          AND d.rule_id IS NULL AND d.grant_id IS NULL AND d.execution_ref IS NULL
      `,
      ).toEqual([{ key: "gmail-history:11:m11" }]);
      if (interruption === "reauthorization") {
        const before = yield* readObservationLedgerCursor(scope.subscriptionId);
        yield* sql`UPDATE exodus_external_accounts SET status='pending', secret_generation=3,
          published_generation=NULL WHERE account_id=${cfg.accountId}`;
        yield* poll;
        expect(yield* readObservationLedgerCursor(scope.subscriptionId)).toEqual(before);
        yield* sql`UPDATE exodus_external_accounts SET status='active', secret_generation=5,
          published_generation=5 WHERE account_id=${cfg.accountId}`;
      }
      const reopened =
        interruption === "restart"
          ? poll.pipe(Effect.provideService(ObservationProcessGeneration, "restarted"))
          : poll;
      yield* reopened;
      yield* reopened;
      yield* reopened;
      expect((yield* deliveries).slice(2)).toEqual([
        {
          key: "gmail-history:12:m12",
          channel: "deterministic_execution",
          status: "suppressed_offline",
        },
        {
          key: "gmail-history:13:m13",
          channel: "deterministic_execution",
          status: "suppressed_offline",
        },
        { key: "gmail-history:14:m14", channel: "notification_view", status: "delivered" },
        { key: "gmail-history:14:m14", channel: "deterministic_execution", status: "pending" },
      ]);
      const beforeRevoke = yield* readObservationLedgerCursor(scope.subscriptionId);
      yield* reopened;
      expect(
        yield* sql`SELECT status FROM exodus_external_accounts WHERE account_id=${cfg.accountId}`,
      ).toEqual([{ status: "revoked" }]);
      expect(yield* readObservationLedgerCursor(scope.subscriptionId)).toEqual(beforeRevoke);
      expect(
        yield* sql`SELECT 1 FROM exodus_observation_events WHERE dedupe_key='gmail-history:15:m15'`,
      ).toEqual([]);
      expect(yield* deliveries).toHaveLength(6);
    }).pipe(Effect.provide(ledger)),
);

it.effect(
  "writes private mail and cursor through the existing FactSink, and excludes unseen tombstones",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* ObservationFactSink;
      yield* seedMailbox;
      const message = { id: "known", threadId: "t", labelIds: ["INBOX"], payload: { headers: [] } };
      const exchange: GmailExchange = (_c, _scope, op) => {
        const body =
          op.kind === "profile"
            ? { historyId: "20" }
            : op.kind === "list"
              ? { messages: [{ id: "known" }] }
              : op.kind === "history"
                ? {
                    historyId: "22",
                    history: [
                      { id: "21", messagesDeleted: [{ message: { id: "never_seen" } }] },
                      { id: "22", messagesDeleted: [{ message: { id: "known" } }] },
                    ],
                  }
                : message;
        return Effect.succeed({ status: 200, body });
      };
      const driver = gmailObservationCollector(exchange);
      const first = yield* driver.collect(scope, null, budget);
      expect((yield* sink.commit(first, null)).recordedCount).toBe(0);
      const saved = yield* readObservationLedgerCursor(scope.subscriptionId);
      expect(saved?.version).toBe(1);
      const second = yield* driver.collect(scope, saved, budget);
      expect(second.facts.map((item) => item.dedupeKey)).toEqual(["gmail-history:22:known"]);
      const receipt = yield* sink.commit(second, saved?.version ?? null);
      expect(receipt.recordedCount).toBe(1);
      expect((yield* readObservationLedgerCursor(scope.subscriptionId))?.version).toBe(2);
      const rows = yield* sql<{ key: string; state: string }>`
      SELECT entity_key AS key, json_extract(state_json, '$.status') AS state
      FROM exodus_observation_entities
      WHERE subscription_id = ${scope.subscriptionId}
    `;
      expect(rows).toEqual([{ key: "gmail:known", state: "removed" }]);
    }).pipe(Effect.provide(ledger)),
);
