import { expect, it } from "@effect/vitest";
import { mailSourceDefinition, normalizeMailFilter } from "@exodus/connector-mail/definition";
import type { GmailExchange } from "@exodus/connector-mail/gmail-sync";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { ScopedObservationSubscription } from "@exodus/observation-core/collector";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { gmailObservationCollector } from "../../../src/composition/connectors/gmailObservationCollector.ts";
import * as Sink from "../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import { readObservationLedgerCursor } from "../../../src/observation/feed/ObservationFeedLive.ts";
import * as OrchestrationEventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";

const cfg = { accountId: "synthetic-mail", label: "INBOX" };
const scope = Schema.decodeSync(ScopedObservationSubscription)({
  subscriptionId: "mail-fixture",
  hostScope: {
    owner: { kind: "user_private" },
    credentialScopeKey: "scope-fixture",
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
const ledger = Sink.layer.pipe(
  Layer.provide(OrchestrationEventStore.layer),
  Layer.provide(layerFromDefinitions([mailSourceDefinition])),
  Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(layerSqliteMigrator))),
);
const budget = { maxFacts: PositiveInt.make(64), timeoutMs: PositiveInt.make(30_000) };

it.effect(
  "writes private mail and cursor through the existing FactSink, and excludes unseen tombstones",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* ObservationFactSink;
      const stamp = "2026-11-26T00:00:00.000Z";
      yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, status, version, created_at, updated_at
      ) VALUES (
        ${scope.subscriptionId}, ${scope.sourceKind}, ${scope.normalizedTarget}, 'scope-fixture',
        ${scope.normalizedFilter}, 'user_private', 'user', 'active', 1, ${stamp}, ${stamp}
      )
    `;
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
