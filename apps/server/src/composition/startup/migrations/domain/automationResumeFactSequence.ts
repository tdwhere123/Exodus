import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const automationResumeFactSequence = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Use the first fact demonstrably past the old fence. A current-version execution
  // bucket also proves its members passed the queue's fence, even after replay pruning.
  // If all such evidence is gone, exclude the ambiguous prefix up to the current ledger head.
  yield* sql`
    WITH projected_facts AS MATERIALIZED (
      SELECT sequence, json_extract(payload_json, '$.entity.value.eventId') AS event_id
      FROM orchestration_events
      WHERE aggregate_kind = 'exodus_observation' AND stream_id = 'exodus_observation'
        AND json_extract(payload_json, '$.entity.entity') = 'event'
    )
    UPDATE exodus_observation_rules AS rule
    SET resume_after_sequence = coalesce(
      (
        SELECT change.sequence - 1
        FROM exodus_observation_changes AS change
        WHERE change.subscription_id = rule.subscription_id AND change.event_id IS NOT NULL
          AND (EXISTS (
            SELECT 1 FROM projected_facts AS replay
            WHERE replay.event_id = change.event_id AND replay.sequence > rule.resume_after_sequence
          ) OR EXISTS (
            SELECT 1 FROM exodus_observation_deliveries AS delivery
            JOIN json_each(delivery.event_ids_json) AS member
            WHERE delivery.rule_id = rule.rule_id AND delivery.rule_version = rule.version
              AND delivery.channel IN ('worker_execution', 'deterministic_execution')
              AND delivery.status IN ('pending', 'admitted', 'unknown')
              AND CASE WHEN json_valid(delivery.coalesce_key)
                THEN json_extract(delivery.coalesce_key, '$.id') = delivery.delivery_id
                ELSE 0
              END
              AND member.value = change.event_id
          ))
        ORDER BY change.sequence
        LIMIT 1
      ),
      (
        SELECT max(sequence) FROM exodus_observation_changes
        WHERE subscription_id = rule.subscription_id
      ),
      0
    )
    WHERE rule.resume_after_sequence > 0
  `;
});
