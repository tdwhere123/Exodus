import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { reconstructCollectionGenerations } from "../015_ObservationTruthLedger.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* reconstructCollectionGenerations();

  // The last replacement clears earlier state and sets the cutoff for subsequent snapshots.
  const replacementBaselines = sql`
    SELECT subscription_id, sequence, occurred_at FROM (
      SELECT b.subscription_id, c.sequence, e.occurred_at,
        row_number() OVER (PARTITION BY b.subscription_id ORDER BY c.sequence DESC) AS precedence
      FROM exodus_observation_subscriptions s
      JOIN exodus_observation_baselines b USING (subscription_id, collection_generation)
      JOIN exodus_observation_events e USING (event_id, subscription_id, collection_generation)
      JOIN exodus_observation_changes c USING (event_id, subscription_id)
      WHERE e.payload_json ->> '$.replacesPriorBaseline' = 1
    ) WHERE precedence = 1
  `;
  yield* sql`
    WITH replacements AS (${replacementBaselines})
    DELETE FROM exodus_observation_entities AS entity WHERE EXISTS (
      SELECT 1 FROM exodus_observation_events e
      JOIN exodus_observation_changes c USING (event_id, subscription_id)
      JOIN replacements r USING (subscription_id)
      WHERE e.subscription_id = entity.subscription_id
        AND e.source_id = entity.source_id AND e.source_revision = entity.source_revision
        AND (c.sequence < r.sequence OR (e.is_baseline = 0 AND e.occurred_at <= r.occurred_at))
    )
  `;

  // The sink prefers newer observations, breaking ties by commit order and baseline array order.
  yield* sql`
    WITH current_events AS (
      SELECT e.subscription_id, e.source_id, e.source_revision, e.occurred_at, e.created_at,
        e.payload_json, e.fact_details_json, c.sequence, b.event_id IS NOT NULL AS is_registered_baseline
      FROM exodus_observation_subscriptions s
      JOIN exodus_observation_events e USING (subscription_id, collection_generation)
      JOIN exodus_observation_changes c USING (event_id, subscription_id)
      LEFT JOIN exodus_observation_baselines b USING (event_id, subscription_id, collection_generation)
      WHERE b.event_id IS NOT NULL
        OR (e.is_baseline = 0 AND json_type(e.fact_details_json, '$.stateSnapshot') IS NOT NULL)
    ),
    replacements AS (${replacementBaselines}),
    replay_events AS (
      SELECT e.*, r.occurred_at AS replacement_captured_at
      FROM current_events e
      LEFT JOIN replacements r USING (subscription_id)
      WHERE r.sequence IS NULL OR e.sequence >= r.sequence
    ),
    candidates AS (
      SELECT e.subscription_id, e.payload_json ->> (item.fullkey || '.entityKey') AS entity_key,
        e.payload_json -> (item.fullkey || '.state') AS state_json, e.source_id, e.source_revision,
        e.payload_json ->> (item.fullkey || '.observedAt') AS observed_at, e.created_at AS updated_at,
        e.sequence, item.key AS entity_ordinal
      FROM replay_events e, json_each(e.payload_json, '$.entities') item
      WHERE e.is_registered_baseline
      UNION ALL
      SELECT subscription_id, fact_details_json ->> '$.entityKey',
        fact_details_json -> '$.stateSnapshot', source_id, source_revision,
        occurred_at, created_at, sequence, 0
      FROM replay_events
      WHERE NOT is_registered_baseline
        AND (replacement_captured_at IS NULL OR occurred_at > replacement_captured_at)
    ),
    ranked AS (
      SELECT *, row_number() OVER (
        PARTITION BY subscription_id, entity_key
        ORDER BY observed_at DESC, sequence DESC, entity_ordinal DESC
      ) AS precedence
      FROM candidates
      WHERE entity_key IS NOT NULL AND state_json IS NOT NULL AND observed_at IS NOT NULL
    )
    INSERT INTO exodus_observation_entities (
      subscription_id, entity_key, state_json, source_id, source_revision, observed_at, updated_at
    )
    SELECT subscription_id, entity_key, state_json, source_id, source_revision, observed_at, updated_at
    FROM ranked WHERE precedence = 1
    ON CONFLICT (subscription_id, entity_key) DO UPDATE SET
      state_json = excluded.state_json, source_id = excluded.source_id,
      source_revision = excluded.source_revision, observed_at = excluded.observed_at,
      updated_at = excluded.updated_at
    WHERE excluded.observed_at > exodus_observation_entities.observed_at
      OR (
        excluded.observed_at = exodus_observation_entities.observed_at
        AND (
          excluded.source_id <> exodus_observation_entities.source_id
          OR excluded.source_revision <> exodus_observation_entities.source_revision
          OR excluded.state_json <> exodus_observation_entities.state_json
        )
      )
  `;
});
