import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const createRichContentSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_ui_views (
      view_id TEXT PRIMARY KEY CHECK (length(trim(view_id)) > 0),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      origin_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      conversation_id TEXT NOT NULL REFERENCES exodus_conversations(conversation_id),
      room_id TEXT REFERENCES exodus_rooms(room_id),
      work_item_id TEXT REFERENCES exodus_work_items(work_item_id),
      project_id TEXT CHECK (project_id IS NULL OR length(trim(project_id)) > 0),
      source_version INTEGER NOT NULL CHECK (source_version >= 1),
      title TEXT,
      components_json TEXT NOT NULL CHECK (
        json_valid(components_json)
        AND json_type(components_json) = 'array'
        AND length(components_json) <= 262144
      ),
      referenced_sources_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(referenced_sources_json)
        AND json_type(referenced_sources_json) = 'array'
      ),
      status TEXT NOT NULL CHECK (status IN ('active', 'invalidated', 'deleted')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (author_kind <> 'bot' OR origin_binding_id IS NOT NULL),
      CHECK ((deleted_at IS NOT NULL) = (status = 'deleted'))
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_ui_views_conversation_idx
    ON exodus_ui_views (conversation_id, created_at, view_id)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_ui_views_author_idx
    ON exodus_ui_views (author_bot_id, status)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_ui_views_room_idx
    ON exodus_ui_views (room_id, status)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_ui_action_receipts (
      action_id TEXT PRIMARY KEY CHECK (length(trim(action_id)) > 0),
      view_id TEXT NOT NULL REFERENCES exodus_ui_views(view_id),
      source_version INTEGER NOT NULL CHECK (source_version >= 1),
      payload_digest TEXT NOT NULL CHECK (length(trim(payload_digest)) > 0),
      action_kind TEXT NOT NULL CHECK (
        action_kind IN ('choice_submit', 'form_submit', 'continue_with_selection')
      ),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      result_json TEXT NOT NULL CHECK (json_valid(result_json)),
      created_at TEXT NOT NULL
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_ui_action_receipts_view_idx
    ON exodus_ui_action_receipts (view_id, created_at)
  `;
});
