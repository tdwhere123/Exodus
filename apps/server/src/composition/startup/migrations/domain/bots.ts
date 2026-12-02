import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const createBotSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_bots (
      bot_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      avatar TEXT,
      identity_color TEXT NOT NULL,
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'archived', 'deleting', 'deleted')),
      deletion_barrier_at TEXT,
      is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1)),
      default_provider_instance_id TEXT,
      default_model TEXT,
      default_effort TEXT,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((deletion_barrier_at IS NOT NULL) = (lifecycle IN ('deleting', 'deleted'))),
      CHECK (is_main = 0 OR lifecycle = 'active'),
      CHECK ((default_provider_instance_id IS NULL) = (default_model IS NULL)),
      CHECK (default_effort IS NULL OR default_model IS NOT NULL)
    ) STRICT
  `;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS exodus_bots_main_idx ON exodus_bots(is_main) WHERE is_main = 1`;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_bots_preserve_deletion_barrier
    BEFORE UPDATE OF deletion_barrier_at, lifecycle ON exodus_bots
    WHEN OLD.deletion_barrier_at IS NOT NULL AND (
      NEW.deletion_barrier_at IS NOT OLD.deletion_barrier_at OR
      (OLD.lifecycle = 'deleted' AND NEW.lifecycle <> 'deleted')
    )
    BEGIN
      SELECT RAISE(ABORT, 'Bot deletion barrier cannot be reversed');
    END
  `;

  // Project IDs are T3 identities. Its rebuildable projection cannot own an Exodus grant.
  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_bot_project_grants (
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      project_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, project_id)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_bot_project_grants_project_idx
    ON exodus_bot_project_grants (project_id, bot_id) WHERE status = 'active'
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_persona_versions (
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('product', 'user', 'bot')),
      owner_id TEXT NOT NULL,
      document_kind TEXT NOT NULL CHECK (
        document_kind IN ('public_baseline', 'about_me', 'self_agreement', 'self_habits')
      ),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
      byte_length INTEGER NOT NULL CHECK (byte_length >= 0 AND byte_length <= 65536),
      char_length INTEGER NOT NULL CHECK (char_length >= 0),
      relative_path TEXT NOT NULL CHECK (
        length(relative_path) > 0
        AND instr(relative_path, '..') = 0
        AND instr(relative_path, char(0)) = 0
      ),
      created_at TEXT NOT NULL,
      trigger_source TEXT NOT NULL CHECK (
        trigger_source IN (
          'seed', 'user_edit', 'bot_self_agreement', 'bot_self_habits',
          'user_revert', 'user_reset', 'product_release'
        )
      ),
      source_ref TEXT,
      previous_revision INTEGER CHECK (previous_revision IS NULL OR previous_revision >= 1),
      PRIMARY KEY (owner_kind, owner_id, document_kind, revision),
      CHECK (
        (document_kind = 'public_baseline' AND owner_kind = 'product' AND owner_id = ''
          AND trigger_source = 'product_release')
        OR (document_kind = 'about_me' AND owner_kind = 'user' AND owner_id = ''
          AND trigger_source IN ('user_edit', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_agreement' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('bot_self_agreement', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_habits' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('seed', 'bot_self_habits', 'user_revert', 'user_reset'))
      ),
      CHECK (previous_revision IS NULL OR previous_revision < revision)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_persona_versions_digest_idx
    ON exodus_persona_versions (owner_kind, owner_id, document_kind, digest)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_persona_versions_path_idx
    ON exodus_persona_versions (relative_path)
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_persona_versions_immutable
    BEFORE UPDATE ON exodus_persona_versions
    BEGIN
      SELECT RAISE(ABORT, 'Persona versions are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_persona_pointers (
      owner_kind TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      document_kind TEXT NOT NULL,
      current_revision INTEGER CHECK (current_revision IS NULL OR current_revision >= 1),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (owner_kind, owner_id, document_kind),
      FOREIGN KEY (owner_kind, owner_id, document_kind, current_revision)
        REFERENCES exodus_persona_versions (owner_kind, owner_id, document_kind, revision)
    ) STRICT
  `;

  yield* createBotExpansionSchema;
});

/** Tables absorbed into 003 after the EngineBaseline snapshot; skipped when those tables already exist. */
export const createBotExpansionSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_bot_skill_configs (
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      skill_id TEXT NOT NULL CHECK (length(trim(skill_id)) > 0),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      version INTEGER NOT NULL CHECK (version >= 1),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, skill_id)
    ) STRICT
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_bot_batches (
      batch_request_id TEXT PRIMARY KEY CHECK (length(trim(batch_request_id)) > 0),
      initiator_kind TEXT NOT NULL CHECK (initiator_kind IN ('user', 'bot')),
      initiator_bot_id TEXT REFERENCES exodus_bots(bot_id),
      initiator_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      source_ref TEXT REFERENCES exodus_source_refs(source_id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (
        (initiator_kind = 'bot') = (
          initiator_bot_id IS NOT NULL
          AND initiator_binding_id IS NOT NULL
          AND source_ref IS NOT NULL
        )
      )
    ) STRICT
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_bot_batches_preserve_provenance
    BEFORE UPDATE OF batch_request_id, initiator_kind, initiator_bot_id, initiator_binding_id, source_ref
      ON exodus_bot_batches
    WHEN NEW.batch_request_id <> OLD.batch_request_id
      OR NEW.initiator_kind <> OLD.initiator_kind
      OR NEW.initiator_bot_id IS NOT OLD.initiator_bot_id
      OR NEW.initiator_binding_id IS NOT OLD.initiator_binding_id
      OR NEW.source_ref IS NOT OLD.source_ref
    BEGIN
      SELECT RAISE(ABORT, 'Bot batch provenance is immutable');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_bot_batch_items (
      batch_request_id TEXT NOT NULL REFERENCES exodus_bot_batches(batch_request_id),
      item_key TEXT NOT NULL CHECK (length(trim(item_key)) > 0),
      item_index INTEGER NOT NULL CHECK (item_index >= 0),
      item_digest TEXT NOT NULL CHECK (length(trim(item_digest)) > 0),
      item_payload_json TEXT NOT NULL CHECK (json_valid(item_payload_json)),
      status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
      bot_id TEXT REFERENCES exodus_bots(bot_id),
      error_code TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (batch_request_id, item_key),
      CHECK ((status = 'succeeded') = (bot_id IS NOT NULL)),
      CHECK ((status = 'failed') = (error_code IS NOT NULL AND error_message IS NOT NULL))
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_bot_batch_items_order_idx
    ON exodus_bot_batch_items (batch_request_id, item_index, item_key)
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_bot_batch_items_preserve_succeeded
    BEFORE UPDATE ON exodus_bot_batch_items
    WHEN OLD.status = 'succeeded' AND (
      NEW.status <> 'succeeded'
      OR NEW.bot_id IS NOT OLD.bot_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Succeeded batch item cannot be reverted or reassigned');
    END
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_bot_deletion_jobs (
      job_id TEXT PRIMARY KEY CHECK (length(trim(job_id)) > 0),
      bot_id TEXT NOT NULL UNIQUE REFERENCES exodus_bots(bot_id),
      barrier_at TEXT NOT NULL CHECK (length(trim(barrier_at)) > 0),
      status TEXT NOT NULL CHECK (
        status IN ('barrier_active', 'cleaning', 'completed', 'failed_retryable')
      ),
      last_error TEXT,
      started_at TEXT NOT NULL CHECK (length(trim(started_at)) > 0),
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      completed_at TEXT CHECK (completed_at IS NULL OR length(trim(completed_at)) > 0),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
      CHECK ((completed_at IS NOT NULL) = (status = 'completed'))
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_exodus_bot_deletion_jobs_status
    ON exodus_bot_deletion_jobs (status, started_at, job_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_bot_deletion_steps (
      job_id TEXT NOT NULL REFERENCES exodus_bot_deletion_jobs(job_id),
      step_kind TEXT NOT NULL CHECK (
        step_kind IN (
          'stop_active_runs',
          'cleanup_observation_rules',
          'cleanup_rich_content',
          'cleanup_persona',
          'cleanup_private_sessions',
          'cleanup_attachments_and_avatar',
          'cleanup_execution_snapshots',
          'finalize_tombstone'
        )
      ),
      status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      detail_json TEXT CHECK (detail_json IS NULL OR json_valid(detail_json)),
      last_error TEXT,
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      completed_at TEXT CHECK (completed_at IS NULL OR length(trim(completed_at)) > 0),
      PRIMARY KEY (job_id, step_kind),
      CHECK ((completed_at IS NOT NULL) = (status = 'completed'))
    ) STRICT
  `;
});
