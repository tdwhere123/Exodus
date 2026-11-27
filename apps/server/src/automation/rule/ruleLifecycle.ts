import {
  PositiveInt,
  type BotId,
  type ObservationDeliveryId,
  type ObservationRuleId,
  type ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  appendObservationChangeInTx,
  readObservationDeliveryInTx,
  readObservationRuleInTx,
  readSubscriptionInTx,
} from "../../observation/truth/observationStore.ts";

const isOwnedSubscription = (sql: SqlClient.SqlClient, botId: BotId) =>
  sql`(exclusive_bot_id = ${botId} OR (owner_kind = 'bot_private' AND owner_id = ${botId}))`;

const ownedRuleIdsSubquery = (sql: SqlClient.SqlClient, botId: BotId) => sql`
  SELECT rule.rule_id FROM exodus_observation_rules AS rule
  JOIN exodus_observation_subscriptions AS sub USING (subscription_id)
  WHERE rule.responsible_bot_id = ${botId}
     OR sub.exclusive_bot_id = ${botId}
     OR (sub.owner_kind = 'bot_private' AND sub.owner_id = ${botId})
`;

export const listBotObservationDependenciesInTx = Effect.fn(
  "ObservationRuleLifecycle.listDependencies",
)(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const subscriptions = yield* sql<{ subscriptionId: ObservationSubscriptionId; status: "active" }>`
    SELECT subscription_id AS subscriptionId, status FROM exodus_observation_subscriptions
    WHERE ${isOwnedSubscription(sql, botId)} AND status = 'active' ORDER BY subscription_id
  `.pipe(NodeSqliteClient.readOnly);
  const rules = yield* sql<{ ruleId: ObservationRuleId; status: "active" }>`
    SELECT rule_id AS ruleId, status FROM exodus_observation_rules
    WHERE rule_id IN (${ownedRuleIdsSubquery(sql, botId)}) AND status = 'active' ORDER BY rule_id
  `.pipe(NodeSqliteClient.readOnly);
  return { subscriptions, rules };
});

export const pauseBotObservationRulesInTx = Effect.fn("ObservationRuleLifecycle.pause")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const ownedRules = ownedRuleIdsSubquery(sql, botId);
      const pausedSubs = yield* sql<{ readonly subscriptionId: ObservationSubscriptionId }>`
          UPDATE exodus_observation_subscriptions
          SET status = 'paused', next_due_at = NULL, updated_at = ${now}, version = version + 1
          WHERE ${isOwnedSubscription(sql, botId)} AND status = 'active'
          RETURNING subscription_id AS subscriptionId
        `;
      const pausedRules = yield* sql<{ readonly ruleId: ObservationRuleId }>`
          UPDATE exodus_observation_rules
          SET status = 'paused', updated_at = ${now}, version = version + 1
          WHERE status = 'active' AND rule_id IN (${ownedRules})
          RETURNING rule_id AS ruleId
        `;
      const deniedDeliveries = yield* sql<{ readonly deliveryId: ObservationDeliveryId }>`
          UPDATE exodus_observation_deliveries
          SET status = 'denied_auth', reason = 'Bot archived', updated_at = ${now}
          WHERE status = 'pending' AND rule_id IN (${ownedRules})
          RETURNING delivery_id AS deliveryId
        `;
      for (const { subscriptionId } of pausedSubs) {
        const sub = yield* readSubscriptionInTx(subscriptionId).pipe(Effect.orDie);
        if (sub !== undefined) {
          yield* appendObservationChangeInTx(
            { kind: "upsert", entity: { entity: "subscription", value: sub } },
            now,
          ).pipe(Effect.orDie);
        }
      }
      for (const { ruleId } of pausedRules) {
        const rule = yield* readObservationRuleInTx(ruleId).pipe(Effect.orDie);
        if (rule !== undefined) {
          yield* appendObservationChangeInTx(
            { kind: "upsert", entity: { entity: "rule", value: rule } },
            now,
          ).pipe(Effect.orDie);
        }
      }
      for (const { deliveryId } of deniedDeliveries) {
        const delivery = yield* readObservationDeliveryInTx(deliveryId).pipe(Effect.orDie);
        if (delivery !== undefined) {
          yield* appendObservationChangeInTx(
            { kind: "upsert", entity: { entity: "delivery", value: delivery } },
            now,
          ).pipe(Effect.orDie);
        }
      }
    }),
  );
});

export const cleanupBotObservationsOnDeleteInTx = Effect.fn("ObservationRuleLifecycle.cleanup")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const ownedRules = ownedRuleIdsSubquery(sql, botId);
        const deletedDeliveries = yield* sql<{ readonly deliveryId: ObservationDeliveryId }>`
          DELETE FROM exodus_observation_deliveries
          WHERE status = 'pending' AND rule_id IN (${ownedRules})
            AND NOT EXISTS (
              SELECT 1 FROM exodus_work_items AS work
              WHERE work.origin_delivery_id = exodus_observation_deliveries.delivery_id
            )
          RETURNING delivery_id AS deliveryId
        `;
        const deniedDeliveries = yield* sql<{ readonly deliveryId: ObservationDeliveryId }>`
          UPDATE exodus_observation_deliveries
          SET status = 'denied_auth', reason = 'Bot permanently deleted', updated_at = ${now}
          WHERE status = 'pending' AND rule_id IN (${ownedRules})
          RETURNING delivery_id AS deliveryId
        `;
        // Keep settled execution accounting and disclosed rules addressable by original rule ID.
        const deletedRules = yield* sql<{
          readonly ruleId: ObservationRuleId;
          readonly version: number;
        }>`
          DELETE FROM exodus_observation_rules
          WHERE rule_id IN (${ownedRules})
            AND NOT EXISTS (
              SELECT 1 FROM exodus_observation_deliveries AS delivery
              WHERE delivery.rule_id = exodus_observation_rules.rule_id
            )
            AND NOT EXISTS (
              SELECT 1 FROM exodus_source_disclosure_grants AS disclosure
              WHERE disclosure.rule_id = exodus_observation_rules.rule_id
            )
          RETURNING rule_id AS ruleId, version
        `;
        // Terminal revoked rules remain immutable under exodus_observation_rules_preserve_invariants.
        const unboundRules = yield* sql<{ readonly ruleId: ObservationRuleId }>`
          UPDATE exodus_observation_rules
          SET status = 'unbound', pending_proposal_json = NULL, grant_id = NULL,
              grant_revision = NULL, updated_at = ${now}, version = version + 1
          WHERE rule_id IN (${ownedRules}) AND status NOT IN ('unbound', 'revoked')
          RETURNING rule_id AS ruleId
        `;
        const deletedSubs = yield* sql<{ readonly subscriptionId: ObservationSubscriptionId }>`
          UPDATE exodus_observation_subscriptions
          SET status = 'deleted', exclusive_bot_id = NULL, next_due_at = NULL,
              updated_at = ${now}, version = version + 1
          WHERE ${isOwnedSubscription(sql, botId)} AND status <> 'deleted'
          RETURNING subscription_id AS subscriptionId
        `;
        for (const { deliveryId } of deletedDeliveries) {
          yield* appendObservationChangeInTx(
            {
              kind: "remove",
              key: { entity: "delivery", deliveryId },
              version: PositiveInt.make(1),
            },
            now,
          ).pipe(Effect.orDie);
        }
        for (const { deliveryId } of deniedDeliveries) {
          const delivery = yield* readObservationDeliveryInTx(deliveryId).pipe(Effect.orDie);
          if (delivery !== undefined) {
            yield* appendObservationChangeInTx(
              { kind: "upsert", entity: { entity: "delivery", value: delivery } },
              now,
            ).pipe(Effect.orDie);
          }
        }
        for (const { ruleId, version } of deletedRules) {
          yield* appendObservationChangeInTx(
            {
              kind: "remove",
              key: { entity: "rule", ruleId },
              version: PositiveInt.make(version + 1),
            },
            now,
          ).pipe(Effect.orDie);
        }
        for (const { ruleId } of unboundRules) {
          const rule = yield* readObservationRuleInTx(ruleId).pipe(Effect.orDie);
          if (rule !== undefined) {
            yield* appendObservationChangeInTx(
              { kind: "upsert", entity: { entity: "rule", value: rule } },
              now,
            ).pipe(Effect.orDie);
          }
        }
        for (const { subscriptionId } of deletedSubs) {
          const sub = yield* readSubscriptionInTx(subscriptionId).pipe(Effect.orDie);
          if (sub !== undefined) {
            yield* appendObservationChangeInTx(
              { kind: "upsert", entity: { entity: "subscription", value: sub } },
              now,
            ).pipe(Effect.orDie);
          }
        }
      }),
    );
  },
);
