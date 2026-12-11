import { assert, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../../src/composition/startup/migrations/Migrations.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const seedBaseReferences = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
    VALUES ('bot-1', 'Mint', 'sage', 'active', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      ('conv-main', 'main', 'bot-1', NULL, 1, ${timestamp}, ${timestamp}),
      ('conv-room', 'room', NULL, 'room-1', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (
      'bind-main', 'conv-main', 'bot-1', 'bot_main', 1, '/scratch', 'thread-main',
      'valid', 1, ${timestamp}, ${timestamp}
    )
  `;
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, revision, created_at, updated_at
    ) VALUES ('room-1', 'conv-room', 'Design Room', 'bot-1', 1, ${timestamp}, ${timestamp})
  `;
});

it.effect("creates strict rich content tables and indexes", () =>
  Effect.gen(function* () {
    yield* runMigrations();

    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ name: string; sql: string }>`
      SELECT name, sql
      FROM sqlite_master
      WHERE type = 'table' AND name IN ('exodus_ui_views', 'exodus_ui_action_receipts')
      ORDER BY name
    `;
    assert.deepStrictEqual(
      tables.map((row) => row.name),
      ["exodus_ui_action_receipts", "exodus_ui_views"],
    );
    for (const table of tables) {
      expect(table.sql).toContain("STRICT");
    }

    const indexes = yield* sql<{ name: string }>`
      SELECT name
      FROM sqlite_master
      WHERE type = 'index' AND tbl_name IN ('exodus_ui_views', 'exodus_ui_action_receipts')
      ORDER BY name
    `;
    expect(indexes.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "exodus_ui_views_conversation_idx",
        "exodus_ui_views_author_idx",
        "exodus_ui_views_room_idx",
        "exodus_ui_action_receipts_view_idx",
      ]),
    );
  }).pipe(Effect.provide(sqlite)),
);

it.effect("enforces CHECK and foreign key constraints on views and action receipts", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    yield* seedBaseReferences;
    const sql = yield* SqlClient.SqlClient;

    yield* sql`
      INSERT INTO exodus_ui_views (
        view_id, author_kind, author_bot_id, origin_binding_id, conversation_id,
        room_id, work_item_id, project_id, source_version, title,
        state_json, nodes_json, referenced_sources_json,
        saved_name, pinned, reusable, saved_at,
        status, created_at, updated_at, deleted_at
      ) VALUES (
        'view-1', 'bot', 'bot-1', 'bind-main', 'conv-main',
        NULL, NULL, NULL, 1, 'Comparison',
        '{}', '[["metric",{"id":"c1","label":"Latency","value":12}]]', '[]',
        'Latency Snapshot', 1, 1, ${timestamp},
        'active', ${timestamp}, ${timestamp}, NULL
      )
    `;

    yield* sql`
      INSERT INTO exodus_ui_action_receipts (
        action_id, view_id, source_version, payload_digest, action_kind,
        payload_json, result_json, created_at
      ) VALUES (
        'action-1', 'view-1', 1, 'digest-1', 'submit',
        '{"values":{"choice":"a"}}', '{"status":"committed"}', ${timestamp}
      )
    `;

    const invalidAuthorBot = yield* Effect.exit(
      sql`
        INSERT INTO exodus_ui_views (
          view_id, author_kind, author_bot_id, origin_binding_id, conversation_id,
          source_version, nodes_json, referenced_sources_json, status, created_at, updated_at
        ) VALUES (
          'view-bad-bot', 'bot', NULL, 'bind-main', 'conv-main',
          1, '[]', '[]', 'active', ${timestamp}, ${timestamp}
        )
      `,
    );
    expect(invalidAuthorBot._tag).toBe("Failure");

    const invalidDeletedAt = yield* Effect.exit(
      sql`
        INSERT INTO exodus_ui_views (
          view_id, author_kind, author_bot_id, origin_binding_id, conversation_id,
          source_version, nodes_json, referenced_sources_json, status, created_at, updated_at, deleted_at
        ) VALUES (
          'view-bad-deleted', 'system', NULL, NULL, 'conv-room',
          1, '[]', '[]', 'deleted', ${timestamp}, ${timestamp}, NULL
        )
      `,
    );
    expect(invalidDeletedAt._tag).toBe("Failure");

    const invalidSavedAt = yield* Effect.exit(
      sql`
        INSERT INTO exodus_ui_views (
          view_id, author_kind, author_bot_id, origin_binding_id, conversation_id,
          source_version, nodes_json, referenced_sources_json,
          saved_name, pinned, reusable, saved_at, status, created_at, updated_at
        ) VALUES (
          'view-bad-saved', 'system', NULL, NULL, 'conv-room',
          1, '[]', '[]', 'Pinned', 1, 0, NULL, 'active', ${timestamp}, ${timestamp}
        )
      `,
    );
    expect(invalidSavedAt._tag).toBe("Failure");

    const invalidActionKind = yield* Effect.exit(
      sql`
        INSERT INTO exodus_ui_action_receipts (
          action_id, view_id, source_version, payload_digest, action_kind,
          payload_json, result_json, created_at
        ) VALUES (
          'action-bad', 'view-1', 1, 'digest-2', 'sort',
          '{}', '{}', ${timestamp}
        )
      `,
    );
    expect(invalidActionKind._tag).toBe("Failure");

    const missingViewFk = yield* Effect.exit(
      sql`
        INSERT INTO exodus_ui_action_receipts (
          action_id, view_id, source_version, payload_digest, action_kind,
          payload_json, result_json, created_at
        ) VALUES (
          'action-orphan', 'view-missing', 1, 'digest-3', 'submit',
          '{}', '{}', ${timestamp}
        )
      `,
    );
    expect(missingViewFk._tag).toBe("Failure");
  }).pipe(Effect.provide(sqlite)),
);
