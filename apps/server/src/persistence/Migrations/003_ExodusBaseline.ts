import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_bots (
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
  yield* sql`CREATE UNIQUE INDEX exodus_bots_main_idx ON exodus_bots(is_main) WHERE is_main = 1`;
  yield* sql`
    CREATE TRIGGER exodus_bots_preserve_deletion_barrier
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
    CREATE TABLE exodus_bot_project_grants (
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
    CREATE INDEX exodus_bot_project_grants_project_idx
    ON exodus_bot_project_grants (project_id, bot_id) WHERE status = 'active'
  `;

  yield* sql`
    CREATE TABLE exodus_conversations (
      conversation_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('main', 'room', 'fork')),
      bot_id TEXT REFERENCES exodus_bots(bot_id),
      room_id TEXT UNIQUE,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((bot_id IS NULL) = (kind = 'room')),
      CHECK ((room_id IS NOT NULL) = (kind = 'room')),
      UNIQUE (conversation_id, kind),
      UNIQUE (conversation_id, bot_id)
    ) STRICT
  `;
  yield* sql`
    CREATE UNIQUE INDEX exodus_conversations_main_idx ON exodus_conversations(bot_id)
    WHERE kind = 'main'
  `;
  yield* sql`CREATE INDEX exodus_conversations_bot_idx ON exodus_conversations(bot_id, kind)`;

  // The target thread ID exists before the native thread is launched.
  yield* sql`
    CREATE TABLE exodus_execution_bindings (
      binding_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      kind TEXT NOT NULL CHECK (kind IN ('bot_main', 'room_member', 'bot_fork', 'ephemeral_worker')),
      generation INTEGER NOT NULL CHECK (generation >= 1),
      project_id TEXT CHECK (project_id IS NULL OR length(project_id) > 0),
      cwd TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      provider_thread_id TEXT,
      provider_session_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('valid', 'invalidated')),
      invalidation_reason TEXT,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      conversation_kind TEXT GENERATED ALWAYS AS (
        CASE kind WHEN 'bot_main' THEN 'main' WHEN 'bot_fork' THEN 'fork' WHEN 'room_member' THEN 'room' END
      ) VIRTUAL,
      conversation_bot_id TEXT GENERATED ALWAYS AS (
        CASE WHEN kind IN ('bot_main', 'bot_fork') THEN bot_id END
      ) VIRTUAL,
      scope_project_key TEXT GENERATED ALWAYS AS (
        CASE WHEN kind = 'room_member' THEN COALESCE(project_id, '') ELSE '' END
      ) VIRTUAL,
      CHECK ((invalidation_reason IS NOT NULL) = (status = 'invalidated')),
      FOREIGN KEY (conversation_id, conversation_kind) REFERENCES exodus_conversations(conversation_id, kind),
      FOREIGN KEY (conversation_id, conversation_bot_id) REFERENCES exodus_conversations(conversation_id, bot_id),
      UNIQUE (binding_id, conversation_id, bot_id, kind, scope_project_key)
    ) STRICT
  `;
  yield* sql`
    CREATE UNIQUE INDEX exodus_execution_bindings_generation_idx
    ON exodus_execution_bindings (conversation_id, bot_id, kind, generation) WHERE kind <> 'ephemeral_worker'
  `;
  yield* sql`
    CREATE INDEX exodus_execution_bindings_bot_project_idx
    ON exodus_execution_bindings (bot_id, project_id, status)
  `;
  yield* sql`CREATE INDEX exodus_execution_bindings_conversation_idx ON exodus_execution_bindings(conversation_id)`;

  // A Room has one conversation, so its ID in this key resolves to the same Room on every read.
  yield* sql`
    CREATE TABLE exodus_current_bindings (
      binding_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      binding_kind TEXT NOT NULL CHECK (binding_kind IN ('bot_main', 'room_member', 'bot_fork')),
      scope_project_id TEXT CHECK (
        scope_project_id IS NULL OR (binding_kind = 'room_member' AND length(scope_project_id) > 0)
      ),
      scope_project_key TEXT GENERATED ALWAYS AS (COALESCE(scope_project_id, '')) VIRTUAL,
      version INTEGER NOT NULL CHECK (version >= 1),
      updated_at TEXT NOT NULL,
      FOREIGN KEY (binding_id, conversation_id, bot_id, binding_kind, scope_project_key)
        REFERENCES exodus_execution_bindings(binding_id, conversation_id, bot_id, kind, scope_project_key)
    ) STRICT
  `;
  yield* sql`
    CREATE UNIQUE INDEX exodus_current_bindings_conversation_idx
    ON exodus_current_bindings (conversation_id) WHERE binding_kind <> 'room_member'
  `;
  yield* sql`
    CREATE UNIQUE INDEX exodus_current_bindings_room_member_idx
    ON exodus_current_bindings (conversation_id, bot_id, scope_project_key) WHERE binding_kind = 'room_member'
  `;

  yield* sql`
    CREATE TABLE exodus_source_refs (
      source_id TEXT PRIMARY KEY,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('bot_private', 'room', 'project', 'restricted_work')),
      owner_id TEXT NOT NULL,
      native_kind TEXT NOT NULL CHECK (native_kind IN ('thread_message', 'room_message', 'project_file', 'work_artifact')),
      native_scope_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      owner_bot_id TEXT GENERATED ALWAYS AS (CASE WHEN owner_kind = 'bot_private' THEN owner_id END)
        VIRTUAL REFERENCES exodus_bots(bot_id),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'user', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      digest TEXT NOT NULL,
      publication_status TEXT NOT NULL CHECK (publication_status IN ('committed', 'interrupted')),
      created_at TEXT NOT NULL,
      deleted_at TEXT,
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (native_kind <> 'room_message' OR (owner_kind = 'room' AND owner_id = native_scope_id)),
      UNIQUE (native_kind, native_scope_id, native_id)
    ) STRICT, WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX exodus_source_refs_owner_idx ON exodus_source_refs(owner_kind, owner_id)`;
  yield* sql`CREATE INDEX exodus_source_refs_author_idx ON exodus_source_refs(author_bot_id)`;
  yield* sql`
    CREATE TRIGGER exodus_source_refs_preserve_identity
    BEFORE UPDATE ON exodus_source_refs
    WHEN NEW.source_id <> OLD.source_id
      OR NEW.owner_kind <> OLD.owner_kind OR NEW.owner_id <> OLD.owner_id
      OR NEW.native_kind <> OLD.native_kind OR NEW.native_scope_id <> OLD.native_scope_id
      OR NEW.native_id <> OLD.native_id OR NEW.author_kind <> OLD.author_kind
      OR NEW.author_bot_id IS NOT OLD.author_bot_id OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (NEW.revision = OLD.revision AND (
        NEW.digest <> OLD.digest OR NEW.publication_status <> OLD.publication_status
      ))
      OR (OLD.deleted_at IS NOT NULL AND (
        NEW.deleted_at IS NOT OLD.deleted_at OR NEW.revision <> OLD.revision
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Source identity and tombstones are immutable, and body changes require a new revision');
    END
  `;

  yield* sql`
    CREATE TRIGGER exodus_source_refs_preserve_rows
    BEFORE DELETE ON exodus_source_refs
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END
  `;
  // SQLite REPLACE can skip delete triggers when recursive triggers are disabled.
  yield* sql`
    CREATE TRIGGER exodus_source_refs_disallow_replacement
    BEFORE INSERT ON exodus_source_refs
    WHEN EXISTS (SELECT 1 FROM exodus_source_refs WHERE source_id = NEW.source_id)
      OR EXISTS (
        SELECT 1 FROM exodus_source_refs
        WHERE native_kind = NEW.native_kind AND native_scope_id = NEW.native_scope_id
          AND native_id = NEW.native_id
      )
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END
  `;

  // Native command keys survive pruning of the outbox and the event log.
  yield* sql`
    CREATE TABLE exodus_command_receipts (
      request_id TEXT PRIMARY KEY,
      receipt_id TEXT NOT NULL UNIQUE,
      command TEXT NOT NULL,
      request_digest TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      outcome_json TEXT NOT NULL CHECK (
        CASE WHEN json_valid(outcome_json) THEN
          COALESCE(
            (outcome_json ->> '$.kind' = 'success' AND json_type(outcome_json, '$.value') IS NOT NULL)
            OR (outcome_json ->> '$.kind' = 'error' AND json_type(outcome_json, '$.error') = 'object'),
            0
          )
        ELSE 0 END
      ),
      attempt_id TEXT,
      native_commands_json TEXT NOT NULL DEFAULT '[]' CHECK (
        CASE WHEN json_valid(native_commands_json)
          THEN json_type(native_commands_json) = 'array' ELSE 0 END
      ),
      created_at TEXT NOT NULL
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_command_receipts_attempt_idx
    ON exodus_command_receipts (attempt_id) WHERE attempt_id IS NOT NULL
  `;

  // Reuse the application event log and its global cursor for Exodus projection deltas.
  yield* sql`
    CREATE INDEX idx_orchestration_events_exodus_sequence
    ON orchestration_events(sequence) WHERE aggregate_kind = 'exodus'
  `;

  yield* sql`
    CREATE TABLE exodus_binding_source_dependencies (
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      project_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (project_id, binding_id)
    ) STRICT, WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE exodus_execution_snapshots (
      snapshot_id TEXT NOT NULL PRIMARY KEY,
      snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
      binding_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.bindingId'))
        VIRTUAL NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      binding_generation INTEGER GENERATED ALWAYS AS (json_extract(snapshot_json, '$.bindingGeneration'))
        VIRTUAL NOT NULL CHECK (binding_generation >= 1),
      thread_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.t3ThreadId')) VIRTUAL NOT NULL,
      run_id TEXT UNIQUE,
      CHECK (snapshot_id IS json_extract(snapshot_json, '$.snapshotId'))
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_execution_snapshots_binding_idx
    ON exodus_execution_snapshots (binding_id, binding_generation, snapshot_id)
  `;
  yield* sql`
    CREATE INDEX exodus_execution_snapshots_thread_idx
    ON exodus_execution_snapshots (thread_id, snapshot_id)
  `;
  // A run can report adoption again after a resume. Keep the earlier observations.
  yield* sql`
    CREATE TABLE exodus_execution_adoptions (
      observation_id INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES exodus_execution_snapshots(run_id),
      adoption_json TEXT NOT NULL CHECK (json_valid(adoption_json)),
      CHECK (run_id IS json_extract(adoption_json, '$.runId'))
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_execution_adoptions_run_idx
    ON exodus_execution_adoptions (run_id, observation_id)
  `;

  yield* sql`
    CREATE TABLE exodus_persona_versions (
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
          AND trigger_source IN ('seed', 'bot_self_agreement', 'user_revert', 'user_reset'))
        OR (document_kind = 'self_habits' AND owner_kind = 'bot' AND length(owner_id) > 0
          AND trigger_source IN ('bot_self_habits', 'user_revert', 'user_reset'))
      ),
      CHECK (previous_revision IS NULL OR previous_revision < revision)
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_persona_versions_digest_idx
    ON exodus_persona_versions (owner_kind, owner_id, document_kind, digest)
  `;
  yield* sql`
    CREATE INDEX exodus_persona_versions_path_idx
    ON exodus_persona_versions (relative_path)
  `;
  yield* sql`
    CREATE TRIGGER exodus_persona_versions_immutable
    BEFORE UPDATE ON exodus_persona_versions
    BEGIN
      SELECT RAISE(ABORT, 'Persona versions are immutable');
    END
  `;

  yield* sql`
    CREATE TABLE exodus_persona_pointers (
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
  yield* sql`
    CREATE TABLE exodus_context_evidence (
      run_id TEXT NOT NULL,
      snapshot_id TEXT NOT NULL,
      assembly_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('prepared', 'rejected', 'submitted', 'unknown')),
      rejection TEXT,
      evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
      PRIMARY KEY (run_id, snapshot_id, assembly_id)
    ) STRICT
  `;
});
