import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const seedReferences = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
    VALUES ('bot', 'Orchid', 'sage', 'active', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      ('main', 'main', 'bot', NULL, 1, ${timestamp}, ${timestamp}),
      ('fork', 'fork', 'bot', NULL, 1, ${timestamp}, ${timestamp}),
      ('room-conversation', 'room', NULL, 'room', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES
      ('main-binding', 'main', 'bot', 'bot_main', 1, '/scratch', 'main-thread', 'valid', 1, ${timestamp}, ${timestamp}),
      ('fork-binding', 'fork', 'bot', 'bot_fork', 1, '/scratch', 'fork-thread', 'valid', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_rooms (
      room_id, conversation_id, name, coordinator_bot_id, revision, created_at, updated_at
    ) VALUES ('room', 'room-conversation', 'Room', 'bot', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
      author_bot_id, revision, digest, publication_status, created_at, deleted_at
    ) VALUES
      ('room-source', 'room', 'room', 'room_message', 'room', 'message', 'user',
       NULL, 1, 'room-digest', 'committed', ${timestamp}, NULL),
      ('work-source', 'restricted_work', 'work', 'work_artifact', 'work', 'report', 'bot',
       'bot', 2, 'work-digest', 'committed', ${timestamp}, NULL),
      ('fork-source', 'bot_private', 'bot', 'thread_message', 'fork-thread', 'note', 'bot',
       'bot', 3, 'fork-digest', 'committed', ${timestamp}, ${timestamp}),
      ('main-source', 'bot_private', 'bot', 'thread_message', 'main-thread', 'summary', 'system',
       NULL, 1, 'main-digest', 'interrupted', ${timestamp}, NULL)
  `;
  yield* sql`
    INSERT INTO exodus_room_messages (
      message_id, room_id, seq, author_kind, source_id, revision, publication_status, body_text,
      created_at, updated_at
    ) VALUES ('message', 'room', 1, 'user', 'room-source', 1, 'committed', 'Hello', ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_work_items (
      work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
      origin_initiator_kind, origin_initiator_bot_id, origin_audience_json, responsible_bot_id, status,
      result_source_id, result_source_revision, version, created_at, updated_at
    ) VALUES (
      'work', 'Publish report', 'Report exists', 'main', 'main-binding',
      'bot', 'bot', '{"kind":"bot_private","botId":"bot"}', 'bot', 'completed',
      'work-source', 2, 1, ${timestamp}, ${timestamp}
    )
  `;
  yield* sql`
    INSERT INTO exodus_forks (
      fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
      origin_cut_run_id, mode, binding_id, title, status, version, created_at, updated_at
    ) VALUES (
      'fork', 'bot', 'main', 'main-binding', 'main-thread', 'run', 'native_fork',
      'fork-binding', 'Branch', 'active', 1, ${timestamp}, ${timestamp}
    )
  `;
  yield* sql`
    INSERT INTO exodus_fork_bring_backs (
      bring_back_id, fork_conversation_id, target_conversation_id, target_binding_id, cited_source_id,
      cited_source_revision, summary_text, created_source_id, created_at
    ) VALUES ('bring-back', 'fork', 'main', 'main-binding', 'fork-source', 3, 'Summary', 'main-source', ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_bot_batches (batch_request_id, initiator_kind, source_ref, created_at, updated_at)
    VALUES ('batch', 'user', 'main-source', ${timestamp}, ${timestamp})
  `;
});

it.effect(
  "preserves source links across Room messages, Work results, Forks, and Bot batches",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations();
      yield* seedReferences;
      expect(yield* sql`
        SELECT source_id, metadata_json FROM exodus_source_refs ORDER BY source_id
      `).toEqual([
        { source_id: "fork-source", metadata_json: null },
        { source_id: "main-source", metadata_json: null },
        { source_id: "room-source", metadata_json: null },
        { source_id: "work-source", metadata_json: null },
      ]);
      expect(yield* sql`
        SELECT m.source_id, w.result_source_id, f.fork_conversation_id, b.cited_source_id,
               b.created_source_id, a.source_ref
        FROM exodus_room_messages m, exodus_work_items w, exodus_forks f,
             exodus_fork_bring_backs b, exodus_bot_batches a
      `).toEqual([
        {
          source_id: "room-source",
          result_source_id: "work-source",
          fork_conversation_id: "fork",
          cited_source_id: "fork-source",
          created_source_id: "main-source",
          source_ref: "main-source",
        },
      ]);
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
      expect(yield* sql`PRAGMA foreign_keys`).toEqual([{ foreign_keys: 1 }]);
      expect(
        yield* sql`
      SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'exodus_source_refs'
        AND name LIKE 'exodus_source_refs_%' ORDER BY name
    `,
      ).toEqual([
        { name: "exodus_source_refs_author_idx" },
        { name: "exodus_source_refs_owner_change_idx" },
        { name: "exodus_source_refs_owner_idx" },
      ]);
      yield* Effect.flip(sql`
      INSERT INTO exodus_room_messages (
        message_id, room_id, seq, author_kind, source_id, revision, publication_status, body_text,
        created_at, updated_at
      ) VALUES ('other', 'room', 2, 'user', 'main-source', 1, 'committed', 'Wrong', ${timestamp}, ${timestamp})
    `);
      yield* Effect.flip(sql`
      INSERT INTO exodus_bot_batches (batch_request_id, initiator_kind, source_ref, created_at, updated_at)
      VALUES ('dangling', 'user', 'missing', ${timestamp}, ${timestamp})
    `);
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET deleted_at = NULL WHERE source_id = 'fork-source'`,
      );
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "checks metadata bounds and prevents identity changes, replacement, and resurrection",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const insertEvent = (
        id: string,
        ownerId: string,
        eventId: string,
        metadata: string | null,
      ) => sql`
      INSERT OR REPLACE INTO exodus_source_refs (
        source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
        revision, digest, publication_status, created_at, metadata_json
      ) VALUES (
        ${id}, 'user_private', ${ownerId}, 'environment_event', 'subscription', ${eventId}, 'system',
        1, 'digest', 'committed', ${timestamp}, ${metadata}
      )
    `;
      yield* sql`PRAGMA recursive_triggers = OFF`;
      yield* insertEvent("source", "user", "event", null);
      yield* Effect.flip(insertEvent("another", "other-owner", "other-event", null));
      for (const metadata of [
        "{",
        "[]",
        "null",
        "{}\0trailing",
        JSON.stringify({ text: "x".repeat(4096) }),
      ]) {
        yield* Effect.flip(insertEvent("another", "user", "other-event", metadata));
      }
      yield* Effect.flip(insertEvent("source", "user", "other-event", null));
      yield* Effect.flip(insertEvent("another", "user", "event", null));
      yield* Effect.flip(sql`DELETE FROM exodus_source_refs WHERE source_id = 'source'`);
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET native_id = 'other-event' WHERE source_id = 'source'`,
      );
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET digest = 'new' WHERE source_id = 'source'`,
      );
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET metadata_json = '{}' WHERE source_id = 'source'`,
      );
      yield* sql`UPDATE exodus_source_refs SET revision = 2, metadata_json = '{}' WHERE source_id = 'source'`;
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET metadata_json = NULL WHERE source_id = 'source'`,
      );
      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${timestamp} WHERE source_id = 'source'`;
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET revision = 3, metadata_json = NULL WHERE source_id = 'source'`,
      );
      yield* Effect.flip(
        sql`UPDATE exodus_source_refs SET deleted_at = NULL WHERE source_id = 'source'`,
      );
    }).pipe(Effect.provide(sqlite)),
);
