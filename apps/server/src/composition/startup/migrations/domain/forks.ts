import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const createForkSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_forks (
      fork_conversation_id TEXT PRIMARY KEY REFERENCES exodus_conversations(conversation_id),
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      origin_conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      origin_binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      origin_thread_id TEXT NOT NULL CHECK (length(trim(origin_thread_id)) > 0),
      origin_cut_run_id TEXT,
      origin_turn_item_id TEXT,
      origin_display_order INTEGER CHECK (origin_display_order IS NULL OR origin_display_order >= 0),
      mode TEXT NOT NULL CHECK (mode IN ('native_fork', 'summary_continuation')),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      binding_id TEXT NOT NULL UNIQUE REFERENCES exodus_execution_bindings(binding_id),
      model_override_provider_instance_id TEXT,
      model_override_model TEXT,
      model_override_effort TEXT,
      handoff_id TEXT REFERENCES exodus_handoff_evidence(handoff_id),
      title TEXT NOT NULL CHECK (length(trim(title)) > 0),
      status TEXT NOT NULL CHECK (status IN ('pending_native_fork', 'active', 'failed', 'archived')),
      failure_reason TEXT,
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (fork_conversation_id <> origin_conversation_id),
      CHECK (binding_id <> origin_binding_id),
      CHECK (
        (mode = 'native_fork' AND origin_cut_run_id IS NOT NULL AND length(trim(origin_cut_run_id)) > 0)
        OR (mode = 'summary_continuation' AND origin_cut_run_id IS NULL)
      ),
      CHECK (
        (
          model_override_provider_instance_id IS NULL
          AND model_override_model IS NULL
          AND model_override_effort IS NULL
        )
        OR (
          model_override_provider_instance_id IS NOT NULL
          AND length(trim(model_override_provider_instance_id)) > 0
          AND model_override_model IS NOT NULL
          AND length(trim(model_override_model)) > 0
          AND (
            model_override_effort IS NULL
            OR length(trim(model_override_effort)) > 0
          )
        )
      ),
      CHECK (
        (status = 'failed' AND failure_reason IS NOT NULL AND length(trim(failure_reason)) > 0)
        OR (status <> 'failed' AND failure_reason IS NULL)
      )
    ) STRICT
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_forks_verify_fork_conversation
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_conversations
      WHERE conversation_id = NEW.fork_conversation_id
        AND kind = 'fork'
        AND bot_id = NEW.bot_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks requires a fork conversation owned by the same bot');
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_forks_verify_origin_conversation
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_conversations
      WHERE conversation_id = NEW.origin_conversation_id
        AND kind IN ('main', 'fork')
        AND bot_id = NEW.bot_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks origin must be a main or fork conversation owned by the same bot');
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_forks_verify_origin_binding
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_execution_bindings
      WHERE binding_id = NEW.origin_binding_id
        AND conversation_id = NEW.origin_conversation_id
        AND bot_id = NEW.bot_id
        AND kind IN ('bot_main', 'bot_fork')
        AND thread_id = NEW.origin_thread_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks origin_binding_id must align with origin conversation, bot, and thread');
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_forks_verify_fork_binding
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_execution_bindings
      WHERE binding_id = NEW.binding_id
        AND conversation_id = NEW.fork_conversation_id
        AND bot_id = NEW.bot_id
        AND kind = 'bot_fork'
        AND project_id IS NEW.project_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks binding_id must align with fork conversation, bot, kind, and project');
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_forks_verify_handoff
    BEFORE INSERT ON exodus_forks
    WHEN NEW.handoff_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_handoff_evidence
        WHERE handoff_id = NEW.handoff_id
          AND target_binding_id = NEW.binding_id
          AND reason = 'fork_summary_continuation'
      )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks handoff_id must reference a fork_summary_continuation handoff for binding_id');
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_forks_immutable_lineage
    BEFORE UPDATE ON exodus_forks
    WHEN NEW.fork_conversation_id <> OLD.fork_conversation_id
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.origin_conversation_id <> OLD.origin_conversation_id
      OR NEW.origin_binding_id <> OLD.origin_binding_id
      OR NEW.origin_thread_id <> OLD.origin_thread_id
      OR NEW.origin_cut_run_id IS NOT OLD.origin_cut_run_id
      OR NEW.origin_turn_item_id IS NOT OLD.origin_turn_item_id
      OR NEW.origin_display_order IS NOT OLD.origin_display_order
      OR NEW.mode <> OLD.mode
      OR NEW.project_id IS NOT OLD.project_id
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.handoff_id IS NOT OLD.handoff_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version <= OLD.version
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks identity and lineage columns are immutable and version must advance');
    END
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_exodus_forks_origin
    ON exodus_forks(origin_conversation_id, created_at DESC, fork_conversation_id)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_exodus_forks_bot
    ON exodus_forks(bot_id, status, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_fork_bring_backs (
      bring_back_id TEXT PRIMARY KEY CHECK (length(trim(bring_back_id)) > 0),
      fork_conversation_id TEXT NOT NULL REFERENCES exodus_forks(fork_conversation_id),
      target_conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      target_binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      cited_source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id),
      cited_source_revision INTEGER NOT NULL CHECK (cited_source_revision >= 1),
      summary_text TEXT NOT NULL CHECK (length(trim(summary_text)) > 0),
      created_source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      created_at TEXT NOT NULL,
      CHECK (fork_conversation_id <> target_conversation_id),
      CHECK (cited_source_id <> created_source_id)
    ) STRICT
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_fork_bring_backs_verify_insert
    BEFORE INSERT ON exodus_fork_bring_backs
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_execution_bindings AS b
      JOIN exodus_conversations AS c ON c.conversation_id = b.conversation_id
      WHERE b.binding_id = NEW.target_binding_id
        AND b.conversation_id = NEW.target_conversation_id
        AND c.kind IN ('main', 'fork')
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_fork_bring_backs target_binding_id must belong to target_conversation_id');
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_fork_bring_backs_immutable_update
    BEFORE UPDATE ON exodus_fork_bring_backs
    BEGIN
      SELECT RAISE(ABORT, 'exodus_fork_bring_backs rows are immutable');
    END
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_fork_bring_backs_immutable_delete
    BEFORE DELETE ON exodus_fork_bring_backs
    BEGIN
      SELECT RAISE(ABORT, 'exodus_fork_bring_backs rows cannot be deleted');
    END
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_exodus_fork_bring_backs_target
    ON exodus_fork_bring_backs(target_conversation_id, created_at, bring_back_id)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_exodus_fork_bring_backs_fork
    ON exodus_fork_bring_backs(fork_conversation_id, created_at, bring_back_id)
  `;
});
