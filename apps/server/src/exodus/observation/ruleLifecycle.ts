import type { BotId, ObservationRuleId, ObservationSubscriptionId } from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const listBotObservationDependenciesInTx = Effect.fn(
  "ObservationRuleLifecycle.listDependencies",
)(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const subscriptions = yield* sql<{ subscriptionId: ObservationSubscriptionId; status: "active" }>`
    SELECT subscription_id AS subscriptionId, status FROM exodus_observation_subscriptions
    WHERE exclusive_bot_id = ${botId} AND status = 'active' ORDER BY subscription_id
  `.pipe(NodeSqliteClient.readOnly);
  const rules = yield* sql<{ ruleId: ObservationRuleId; status: "active" }>`
    SELECT rule_id AS ruleId, status FROM exodus_observation_rules
    WHERE responsible_bot_id = ${botId} AND status = 'active' ORDER BY rule_id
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
      yield* sql`
          UPDATE exodus_observation_subscriptions
          SET status = 'paused', updated_at = ${now}, version = version + 1
          WHERE exclusive_bot_id = ${botId} AND status = 'active'
        `;
      yield* sql`
          UPDATE exodus_observation_rules
          SET status = 'paused', updated_at = ${now}, version = version + 1
          WHERE responsible_bot_id = ${botId} AND status = 'active'
        `;
      yield* sql`
          UPDATE exodus_observation_deliveries
          SET status = 'denied_auth', reason = 'Bot archived', updated_at = ${now}
          WHERE status = 'pending' AND rule_id IN (
            SELECT rule_id FROM exodus_observation_rules WHERE responsible_bot_id = ${botId}
            UNION
            SELECT rule.rule_id FROM exodus_observation_rules AS rule
            JOIN exodus_observation_subscriptions AS sub USING (subscription_id)
            WHERE sub.exclusive_bot_id = ${botId}
          )
        `;
    }),
  );
});

export const cleanupBotObservationsOnDeleteInTx = Effect.fn("ObservationRuleLifecycle.cleanup")(
  function* (botId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const ownedRules = sql`
          SELECT rule.rule_id FROM exodus_observation_rules AS rule
          JOIN exodus_observation_subscriptions AS sub USING (subscription_id)
          WHERE rule.responsible_bot_id = ${botId} OR sub.exclusive_bot_id = ${botId}
        `;
        yield* sql`
          DELETE FROM exodus_observation_deliveries
          WHERE status = 'pending' AND rule_id IN (${ownedRules})
            AND NOT EXISTS (
              SELECT 1 FROM exodus_work_items AS work
              WHERE work.origin_delivery_id = exodus_observation_deliveries.delivery_id
            )
        `;
        yield* sql`
          UPDATE exodus_observation_deliveries
          SET status = 'denied_auth', reason = 'Bot permanently deleted', updated_at = ${now}
          WHERE status = 'pending' AND rule_id IN (${ownedRules})
        `;
        // Keep settled execution accounting and disclosed/correlated rules addressable by original rule ID.
        yield* sql`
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
            AND NOT EXISTS (
              SELECT 1 FROM exodus_observation_correlations AS correlation
              WHERE correlation.rule_id = exodus_observation_rules.rule_id
            )
        `;
        yield* sql`
          UPDATE exodus_observation_rules
          SET status = 'unbound', pending_proposal_json = NULL, grant_id = NULL,
              grant_revision = NULL, updated_at = ${now}, version = version + 1
          WHERE rule_id IN (${ownedRules}) AND status <> 'unbound'
        `;
        yield* sql`
          UPDATE exodus_observation_subscriptions
          SET status = 'deleted', exclusive_bot_id = NULL, next_due_at = NULL,
              updated_at = ${now}, version = version + 1
          WHERE exclusive_bot_id = ${botId}
        `;
      }),
    );
  },
);
