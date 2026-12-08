import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const rebuildSubscriptions = Effect.fn("ObservationTruthLedger.rebuildSubscriptions")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TEMP TABLE observation_subscriptions_backup AS SELECT * FROM exodus_observation_subscriptions`;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_observation_subscriptions)`;
  if (!columns.some(({ name }) => name === "collection_generation")) {
    yield* sql`ALTER TABLE observation_subscriptions_backup ADD COLUMN collection_generation INTEGER NOT NULL DEFAULT 1`;
  }
  yield* sql`DROP TABLE exodus_observation_subscriptions`;
  yield* sql`
    CREATE TABLE exodus_observation_subscriptions (
      subscription_id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL CHECK (length(trim(source_kind, char(9, 10, 11, 12, 13, 32))) > 0),
      target_key TEXT NOT NULL,
      credential_scope_key TEXT NOT NULL,
      filter_digest TEXT NOT NULL,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('user_private', 'project', 'room', 'bot_private')),
      owner_id TEXT NOT NULL CHECK (owner_kind <> 'user_private' OR owner_id = 'user'),
      owner_bot_id TEXT GENERATED ALWAYS AS (CASE WHEN owner_kind = 'bot_private' THEN owner_id END)
        VIRTUAL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (owner_kind <> 'project' OR (project_id IS NOT NULL AND project_id = owner_id)),
      exclusive_bot_id TEXT REFERENCES exodus_bots(bot_id),
      schedule_json TEXT CHECK (schedule_json IS NULL OR json_valid(schedule_json)),
      next_due_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'revoked', 'deleted')),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      collection_generation INTEGER NOT NULL DEFAULT 1 CHECK (collection_generation >= 1)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_observation_subscriptions_due_idx
    ON exodus_observation_subscriptions (next_due_at, subscription_id)
    WHERE status = 'active' AND next_due_at IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX exodus_observation_subscriptions_shared_idx
    ON exodus_observation_subscriptions (source_kind, target_key, credential_scope_key, filter_digest)
    WHERE status = 'active'
  `;
  yield* sql`
    CREATE INDEX exodus_observation_subscriptions_bot_idx
    ON exodus_observation_subscriptions (exclusive_bot_id, status) WHERE exclusive_bot_id IS NOT NULL
  `;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest, owner_kind,
      owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at, status, version,
      created_at, updated_at, collection_generation
    )
    SELECT subscription_id, source_kind, target_key, credential_scope_key, filter_digest, owner_kind,
      owner_id, project_id, exclusive_bot_id, schedule_json, next_due_at, status, version,
      created_at, updated_at, collection_generation FROM observation_subscriptions_backup
  `;
  yield* sql`DROP TABLE observation_subscriptions_backup`;
});

const rebuildEvents = Effect.fn("ObservationTruthLedger.rebuildEvents")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TEMP TABLE observation_events_backup AS
    SELECT * FROM exodus_observation_events ORDER BY rowid
  `;
  const columns = new Set(
    (yield* sql<{ name: string }>`PRAGMA table_info(exodus_observation_events)`).map(
      ({ name }) => name,
    ),
  );
  if (!columns.has("is_baseline")) {
    yield* sql`ALTER TABLE observation_events_backup ADD COLUMN is_baseline INTEGER NOT NULL DEFAULT 0`;
  }
  if (!columns.has("fact_details_json")) {
    yield* sql`ALTER TABLE observation_events_backup ADD COLUMN fact_details_json TEXT`;
  }
  if (!columns.has("collection_generation")) {
    yield* sql`ALTER TABLE observation_events_backup ADD COLUMN collection_generation INTEGER NOT NULL DEFAULT 1`;
  }
  yield* sql`DROP TABLE exodus_observation_events`;
  yield* sql`
    CREATE TABLE exodus_observation_events (
      event_id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      dedupe_key TEXT NOT NULL,
      source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      relay_received_at TEXT,
      summary_title TEXT NOT NULL CHECK (length(trim(summary_title)) > 0 AND length(summary_title) <= 256),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      created_at TEXT NOT NULL,
      is_baseline INTEGER NOT NULL DEFAULT 0 CHECK (is_baseline IN (0, 1)),
      fact_details_json TEXT CHECK (fact_details_json IS NULL OR json_valid(fact_details_json)),
      collection_generation INTEGER NOT NULL DEFAULT 1 CHECK (collection_generation >= 1),
      UNIQUE (subscription_id, collection_generation, dedupe_key)
    ) STRICT
  `;
  yield* sql`ALTER TABLE exodus_observation_events ADD COLUMN producer_generation TEXT`;
  yield* sql`
    CREATE INDEX exodus_observation_events_occurred_idx
    ON exodus_observation_events (subscription_id, occurred_at DESC, event_id DESC)
  `;
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at, received_at,
      relay_received_at, summary_title, payload_json, created_at, is_baseline, fact_details_json,
      collection_generation
    )
    SELECT event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at, received_at,
      relay_received_at, summary_title, payload_json, created_at, is_baseline, fact_details_json,
      collection_generation FROM observation_events_backup
    ORDER BY rowid
  `;
  yield* sql`DROP TABLE observation_events_backup`;
});

const rebuildDeliveries = Effect.fn("ObservationTruthLedger.rebuildDeliveries")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TEMP TABLE observation_deliveries_backup AS SELECT * FROM exodus_observation_deliveries`;
  yield* sql`DROP TABLE exodus_observation_deliveries`;
  yield* sql`
    CREATE TABLE "exodus_observation_deliveries" (
      delivery_id TEXT PRIMARY KEY CHECK (length(trim(delivery_id)) > 0),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      rule_id TEXT REFERENCES exodus_observation_rules(rule_id),
      rule_version INTEGER CHECK (rule_version IS NULL OR rule_version >= 1),
      channel TEXT NOT NULL CHECK (
        channel IN ('notification_view', 'worker_execution', 'deterministic_execution')
      ),
      grant_id TEXT REFERENCES exodus_automation_grants(grant_id),
      grant_revision INTEGER CHECK (grant_revision IS NULL OR grant_revision >= 1),
      coalesce_key TEXT NOT NULL CHECK (length(trim(coalesce_key)) > 0),
      event_ids_json TEXT NOT NULL CHECK (
        json_valid(event_ids_json) AND json_type(event_ids_json) = 'array'
      ),
      source_refs_json TEXT NOT NULL CHECK (
        json_valid(source_refs_json) AND json_type(source_refs_json) = 'array'
      ),
      sealed_action_json TEXT CHECK (
        sealed_action_json IS NULL OR (
          json_valid(sealed_action_json)
          AND json_type(sealed_action_json) = 'object'
          AND json_type(sealed_action_json, '$.schemaVersion') = 'integer'
          AND sealed_action_json ->> '$.schemaVersion' = 1
          AND json_type(sealed_action_json, '$.targetKind') = 'text'
          AND json_type(sealed_action_json, '$.causalRootId') = 'text'
          AND json_type(sealed_action_json, '$.causalParentId') IN ('null', 'text')
          AND json_type(sealed_action_json, '$.causalDepth') = 'integer'
          AND (sealed_action_json ->> '$.causalDepth') >= 0
          AND json_type(sealed_action_json, '$.disclosures') = 'array'
        ) IS TRUE
      ),
      timing_generation TEXT CHECK (timing_generation IS NULL OR length(trim(timing_generation)) > 0),
      due_mono_ms INTEGER CHECK (due_mono_ms IS NULL OR due_mono_ms >= 0),
      claim_generation TEXT CHECK (claim_generation IS NULL OR length(trim(claim_generation)) > 0),
      claimed_mono_ms INTEGER CHECK (claimed_mono_ms IS NULL OR claimed_mono_ms >= 0),
      status TEXT NOT NULL CHECK (
        status IN (
          'pending', 'delivered', 'admitted', 'withheld_rule_paused',
          'suppressed_quota', 'suppressed_offline', 'denied_auth', 'failed', 'unknown', 'expired', 'unsupported_source'
        )
      ),
      execution_ref TEXT CHECK (execution_ref IS NULL OR length(trim(execution_ref)) > 0),
      reason TEXT CHECK (reason IS NULL OR length(trim(reason)) > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((grant_id IS NULL) = (grant_revision IS NULL)),
      CHECK ((timing_generation IS NULL) = (due_mono_ms IS NULL)),
      CHECK ((claim_generation IS NULL) = (claimed_mono_ms IS NULL)),
      CHECK (
        (
          channel = 'notification_view'
          AND rule_id IS NULL
          AND rule_version IS NULL
          AND grant_id IS NULL
          AND sealed_action_json IS NULL
          AND timing_generation IS NULL
          AND claim_generation IS NULL
          AND status IN ('pending', 'delivered', 'failed', 'unknown')
        )
        OR (
          channel IN ('worker_execution', 'deterministic_execution')
          AND rule_id IS NOT NULL
          AND rule_version IS NOT NULL
          AND status IN (
            'pending', 'admitted', 'withheld_rule_paused', 'suppressed_quota',
            'suppressed_offline', 'denied_auth', 'failed', 'unknown', 'expired', 'unsupported_source'
          )
        )
      ),
      CHECK (
        claim_generation IS NULL
        OR (sealed_action_json IS NOT NULL AND status IN ('admitted', 'failed', 'unknown'))
      ),
      UNIQUE (subscription_id, channel, coalesce_key),
      FOREIGN KEY (subscription_id, rule_id)
        REFERENCES exodus_observation_rules(subscription_id, rule_id)
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX exodus_delivery_grant_claim_idx
    ON exodus_observation_deliveries (grant_id, claim_generation, claimed_mono_ms)
    WHERE grant_id IS NOT NULL AND claimed_mono_ms IS NOT NULL
  `;
  yield* sql`
    CREATE TRIGGER exodus_observation_deliveries_preserve_invariants
    BEFORE UPDATE ON exodus_observation_deliveries
    WHEN NEW.delivery_id <> OLD.delivery_id
      OR NEW.subscription_id <> OLD.subscription_id
      OR NEW.rule_id IS NOT OLD.rule_id
      OR NEW.rule_version IS NOT OLD.rule_version
      OR NEW.channel <> OLD.channel
      OR NEW.grant_id IS NOT OLD.grant_id
      OR NEW.grant_revision IS NOT OLD.grant_revision
      OR NEW.created_at <> OLD.created_at
      OR (OLD.claim_generation IS NOT NULL AND (
        NEW.claim_generation IS NOT OLD.claim_generation
        OR NEW.claimed_mono_ms IS NOT OLD.claimed_mono_ms
        OR NEW.sealed_action_json IS NOT OLD.sealed_action_json
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Observation delivery identity and claimed action are immutable');
    END
  `;
  yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
      coalesce_key, event_ids_json, source_refs_json, sealed_action_json, timing_generation,
      due_mono_ms, claim_generation, claimed_mono_ms, status, execution_ref, reason, created_at, updated_at
    )
    SELECT delivery_id, subscription_id, rule_id, rule_version, channel, grant_id, grant_revision,
      CASE WHEN channel = 'notification_view' AND rule_id IS NULL AND json_array_length(event_ids_json) = 1
        THEN json_extract(event_ids_json, '$[0]') ELSE coalesce_key END,
      event_ids_json, source_refs_json, sealed_action_json, timing_generation,
      due_mono_ms, claim_generation, claimed_mono_ms, status, execution_ref, reason, created_at, updated_at
    FROM observation_deliveries_backup
  `;
  yield* sql`DROP TABLE observation_deliveries_backup`;
});

const addCoverageDetails = Effect.fn("ObservationTruthLedger.addCoverageDetails")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const cursors = yield* sql<{ name: string }>`PRAGMA table_info(exodus_observation_cursors)`;
  if (!cursors.some(({ name }) => name === "coverage_details_json")) {
    yield* sql`
      ALTER TABLE exodus_observation_cursors ADD COLUMN coverage_details_json TEXT
        CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json))
    `;
  }
  const intervals = yield* sql<{
    name: string;
  }>`PRAGMA table_info(exodus_observation_coverage_intervals)`;
  if (!intervals.some(({ name }) => name === "coverage_details_json")) {
    yield* sql`
      ALTER TABLE exodus_observation_coverage_intervals ADD COLUMN coverage_details_json TEXT
        CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json))
    `;
  }
});

const disambiguateGenerationDedupeKeys = Effect.fn(
  "ObservationTruthLedger.disambiguateGenerationDedupeKeys",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Each committed sequence owns a distinct key prefix. Check every stored generation for
  // keys already using that prefix and keep the earliest fact as the dedupe target.
  yield* sql`
    WITH RECURSIVE ranked_events AS (
      SELECT e.event_id, e.subscription_id, t.sequence, row_number() OVER (
        PARTITION BY e.subscription_id, t.generation, e.dedupe_key
        ORDER BY t.sequence, e.event_id
      ) AS precedence
      FROM observation_generation_timeline t
      JOIN exodus_observation_events e USING (event_id, subscription_id)
    ),
    candidate_keys(event_id, subscription_id, key_prefix, suffix) AS (
      SELECT event_id, subscription_id, 'generation-repair:' || sequence || ':', 0
      FROM ranked_events WHERE precedence > 1
      UNION ALL
      SELECT candidate.event_id, candidate.subscription_id, candidate.key_prefix, candidate.suffix + 1
      FROM candidate_keys candidate
      WHERE EXISTS (
        SELECT 1 FROM exodus_observation_events existing
        WHERE existing.subscription_id = candidate.subscription_id
          AND existing.dedupe_key = candidate.key_prefix || candidate.suffix
      )
    )
    UPDATE exodus_observation_events AS e
    SET dedupe_key = candidate.key_prefix || candidate.suffix
    FROM candidate_keys candidate
    WHERE e.event_id = candidate.event_id AND NOT EXISTS (
      SELECT 1 FROM exodus_observation_events existing
      WHERE existing.subscription_id = candidate.subscription_id
        AND existing.dedupe_key = candidate.key_prefix || candidate.suffix
    )
  `;
});

export const reconstructCollectionGenerations = Effect.fn(
  "ObservationTruthLedger.reconstructCollectionGenerations",
)(function* () {
  const sql = yield* SqlClient.SqlClient;
  const resetReason = "Subscription identity or credential scope changed; new baseline required";
  // Recovery preserves the original endpoints and collector intervals carry structured details.
  // The reset itself writes a bare point interval at its commit time.
  yield* sql`
    CREATE TEMP TABLE observation_generation_timeline AS
    WITH resets AS (
      SELECT c.subscription_id, c.sequence FROM exodus_observation_changes c
      JOIN exodus_observation_coverage_intervals i USING (subscription_id, cursor_version, interval_ordinal)
      WHERE i.coverage_mode = 'history_gap' AND i.gap_reason = ${resetReason}
        AND i.interval_ordinal = 0 AND i.coverage_details_json IS NULL
        AND i.covered_from_at = i.created_at AND i.covered_through_at = i.created_at
    )
    SELECT c.event_id, c.subscription_id, c.sequence,
      1 + count(r.sequence) OVER (
        PARTITION BY c.subscription_id ORDER BY c.sequence ROWS UNBOUNDED PRECEDING
      ) AS generation
    FROM exodus_observation_changes c
    JOIN (SELECT DISTINCT subscription_id FROM resets) affected USING (subscription_id)
    LEFT JOIN resets r ON r.sequence = c.sequence
  `;
  yield* disambiguateGenerationDedupeKeys();
  const [range] = yield* sql<{ generationOffset: number | null }>`
    SELECT max(max(generation), (SELECT max(collection_generation) FROM exodus_observation_events))
      AS generationOffset FROM observation_generation_timeline
  `;
  // Move changed rows out of the unique dedupe-key range before assigning their final generations.
  yield* sql`
    UPDATE exodus_observation_events AS e
    SET collection_generation = t.generation + ${range?.generationOffset ?? 0}
    FROM observation_generation_timeline t
    WHERE e.event_id = t.event_id AND e.subscription_id = t.subscription_id
      AND e.collection_generation <> t.generation
  `;
  yield* sql`
    UPDATE exodus_observation_events AS e SET collection_generation = t.generation
    FROM observation_generation_timeline t
    WHERE e.event_id = t.event_id AND e.subscription_id = t.subscription_id
      AND e.collection_generation <> t.generation
  `;
  yield* sql`
    UPDATE exodus_observation_baselines AS b SET collection_generation = t.generation
    FROM observation_generation_timeline t
    WHERE b.event_id = t.event_id AND b.subscription_id = t.subscription_id
      AND b.collection_generation <> t.generation
  `;
  yield* sql`
    CREATE TEMP TABLE observation_current_generations AS
    SELECT subscription_id, max(generation) AS generation
    FROM observation_generation_timeline GROUP BY subscription_id
  `;
  yield* sql`
    DELETE FROM exodus_observation_entities AS entity WHERE EXISTS (
      SELECT 1 FROM observation_current_generations g
      JOIN exodus_observation_events e USING (subscription_id)
      WHERE g.subscription_id = entity.subscription_id
        AND e.source_id = entity.source_id AND e.source_revision = entity.source_revision
        AND e.collection_generation < g.generation
    )
  `;
  yield* sql`
    UPDATE exodus_observation_subscriptions AS s SET collection_generation = g.generation
    FROM observation_current_generations g
    WHERE s.subscription_id = g.subscription_id AND s.collection_generation <> g.generation
  `;
  yield* sql`DROP TABLE observation_current_generations`;
  yield* sql`DROP TABLE observation_generation_timeline`;
});

const ensureBaselines = Effect.fn("ObservationTruthLedger.ensureBaselines")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_observation_baselines)`;
  const hasLegacyBaselines =
    columns.length > 0 && !columns.some(({ name }) => name === "collection_generation");
  if (hasLegacyBaselines) {
    yield* sql`
      CREATE TEMP TABLE observation_baselines_backup AS
      SELECT event_id, subscription_id FROM exodus_observation_baselines
    `;
    yield* sql`DROP TABLE exodus_observation_baselines`;
  }
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_observation_baselines (
      event_id TEXT PRIMARY KEY REFERENCES exodus_observation_events(event_id),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      collection_generation INTEGER NOT NULL CHECK (collection_generation >= 1)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_observation_baselines_generation_idx
    ON exodus_observation_baselines (subscription_id, collection_generation)
  `;
  if (hasLegacyBaselines) {
    yield* sql`
      INSERT INTO exodus_observation_baselines (event_id, subscription_id, collection_generation)
      SELECT b.event_id, b.subscription_id, e.collection_generation
      FROM observation_baselines_backup b JOIN exodus_observation_events e USING (event_id)
    `;
    yield* sql`DROP TABLE observation_baselines_backup`;
  }
  yield* sql`
    INSERT INTO exodus_observation_baselines (event_id, subscription_id, collection_generation)
    SELECT event_id, subscription_id, collection_generation
    FROM exodus_observation_events WHERE is_baseline = 1
    ON CONFLICT (event_id) DO NOTHING
  `;
});

const ensureLedger = Effect.fn("ObservationTruthLedger.ensureLedger")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [existingFeed] = yield* sql`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'exodus_observation_changes'
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_observation_entities (
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      entity_key TEXT NOT NULL CHECK (length(trim(entity_key)) > 0),
      state_json TEXT NOT NULL CHECK (json_valid(state_json)),
      source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      observed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (subscription_id, entity_key)
    ) STRICT
  `;

  // Consumer ordering survives projection-log retention and includes coverage-only commits.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_observation_changes (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      event_id TEXT UNIQUE REFERENCES exodus_observation_events(event_id),
      cursor_version INTEGER,
      interval_ordinal INTEGER,
      UNIQUE (subscription_id, cursor_version, interval_ordinal),
      FOREIGN KEY (subscription_id, cursor_version, interval_ordinal)
        REFERENCES exodus_observation_coverage_intervals(subscription_id, cursor_version, interval_ordinal),
      CHECK (
        (event_id IS NOT NULL AND cursor_version IS NULL AND interval_ordinal IS NULL)
        OR (event_id IS NULL AND cursor_version IS NOT NULL AND interval_ordinal IS NOT NULL)
      )
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_observation_changes_subscription_idx
    ON exodus_observation_changes (subscription_id, sequence)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_observation_consumer_cursors (
      consumer_kind TEXT NOT NULL CHECK (consumer_kind IN ('automation', 'workflow', 'awareness', 'alaya')),
      consumer_id TEXT NOT NULL CHECK (length(trim(consumer_id)) > 0),
      scope_key TEXT NOT NULL CHECK (length(trim(scope_key)) > 0),
      sequence INTEGER NOT NULL REFERENCES exodus_observation_changes(sequence),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (consumer_kind, consumer_id, scope_key)
    ) STRICT
  `;

  if (existingFeed === undefined) {
    // Reconstruct order from record times and insertion order within each table.
    yield* sql`
      INSERT INTO exodus_observation_changes (subscription_id, event_id, cursor_version, interval_ordinal)
      SELECT subscription_id, event_id, cursor_version, interval_ordinal FROM (
        SELECT subscription_id, event_id, NULL AS cursor_version, NULL AS interval_ordinal,
          created_at, 0 AS record_kind, rowid AS record_order
        FROM exodus_observation_events
        UNION ALL
        SELECT subscription_id, NULL, cursor_version, interval_ordinal, created_at, 1, rowid
        FROM exodus_observation_coverage_intervals
      ) ORDER BY created_at, record_kind, record_order
    `;
  }
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Rebuilt tables keep their original keys. Ledger triggers resume after the copy.
  yield* sql`PRAGMA defer_foreign_keys = ON`;
  yield* sql`DROP TRIGGER IF EXISTS exodus_observation_events_append_change`;
  yield* sql`DROP TRIGGER IF EXISTS exodus_observation_coverage_append_change`;
  yield* rebuildSubscriptions();
  yield* rebuildEvents();
  yield* rebuildDeliveries();
  yield* addCoverageDetails();
  yield* ensureLedger();
  yield* ensureBaselines();
  yield* reconstructCollectionGenerations();

  yield* sql`
    CREATE TRIGGER exodus_observation_events_append_change
    AFTER INSERT ON exodus_observation_events
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, event_id)
      VALUES (NEW.subscription_id, NEW.event_id);
      INSERT INTO exodus_observation_baselines (event_id, subscription_id, collection_generation)
      SELECT NEW.event_id, NEW.subscription_id, NEW.collection_generation WHERE NEW.is_baseline = 1;
    END
  `;
  yield* sql`
    CREATE TRIGGER exodus_observation_coverage_append_change
    AFTER INSERT ON exodus_observation_coverage_intervals
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, cursor_version, interval_ordinal)
      VALUES (NEW.subscription_id, NEW.cursor_version, NEW.interval_ordinal);
    END
  `;
});
