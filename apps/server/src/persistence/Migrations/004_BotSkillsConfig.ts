import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE exodus_bot_skill_configs (
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      skill_id TEXT NOT NULL CHECK (length(trim(skill_id)) > 0),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      version INTEGER NOT NULL CHECK (version >= 1),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, skill_id)
    ) STRICT
  `;

  yield* sql`
    CREATE TABLE exodus_bot_batches (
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
    CREATE TRIGGER exodus_bot_batches_preserve_provenance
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
    CREATE TABLE exodus_bot_batch_items (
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
    CREATE INDEX exodus_bot_batch_items_order_idx
    ON exodus_bot_batch_items (batch_request_id, item_index, item_key)
  `;

  yield* sql`
    CREATE TRIGGER exodus_bot_batch_items_preserve_succeeded
    BEFORE UPDATE ON exodus_bot_batch_items
    WHEN OLD.status = 'succeeded' AND (
      NEW.status <> 'succeeded'
      OR NEW.bot_id IS NOT OLD.bot_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Succeeded batch item cannot be reverted or reassigned');
    END
  `;
});
