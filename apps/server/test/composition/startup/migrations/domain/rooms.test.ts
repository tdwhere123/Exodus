import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../../src/composition/startup/migrations/Migrations.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      ('bot-1', 'Orchid', 'sage', 'active', 1, 1, ${timestamp}, ${timestamp}),
      ('bot-2', 'Cedar', 'blue', 'active', 0, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      ('conv-main-1', 'main', 'bot-1', NULL, 1, ${timestamp}, ${timestamp}),
      ('conv-room-1', 'room', NULL, 'room-1', 1, ${timestamp}, ${timestamp}),
      ('conv-room-2', 'room', NULL, 'room-2', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES
      ('bind-room-1-bot-2', 'conv-room-1', 'bot-2', 'room_member', 1, NULL,
       '/scratch', 'thread-room-1-bot-2', 'valid', 1, ${timestamp}, ${timestamp})
  `;
  return sql;
});

describe("Room persistence", () => {
  it.effect("enforces Room, member, coordinator integrity, and room-conversation alignment", () =>
    Effect.gen(function* () {
      const sql = yield* setup;

      // Room cannot bind to a main conversation or mismatched room_id.
      yield* Effect.flip(sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id,
            next_seq, revision, created_at, updated_at
          ) VALUES (
            'room-1', 'conv-main-1', 'Invalid', 'bot-1', NULL, 1, 1, ${timestamp}, ${timestamp}
          )
        `);
      yield* Effect.flip(sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id,
            next_seq, revision, created_at, updated_at
          ) VALUES (
            'room-wrong', 'conv-room-1', 'Invalid', 'bot-1', NULL, 1, 1, ${timestamp}, ${timestamp}
          )
        `);

      // Blank name or project_id is rejected.
      yield* Effect.flip(sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id,
            next_seq, revision, created_at, updated_at
          ) VALUES (
            'room-1', 'conv-room-1', '   ', 'bot-1', NULL, 1, 1, ${timestamp}, ${timestamp}
          )
        `);
      yield* Effect.flip(sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id,
            next_seq, revision, created_at, updated_at
          ) VALUES (
            'room-1', 'conv-room-1', 'Valid', 'bot-1', '  ', 1, 1, ${timestamp}, ${timestamp}
          )
        `);

      yield* sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id,
            next_seq, revision, created_at, updated_at
          ) VALUES
            ('room-1', 'conv-room-1', 'Design Room', 'bot-1', NULL, 1, 1, ${timestamp}, ${timestamp}),
            ('room-2', 'conv-room-2', 'Ops Room', 'bot-1', 'proj-1', 1, 1, ${timestamp}, ${timestamp})
        `;
      yield* sql`
          INSERT INTO exodus_room_members (
            room_id, bot_id, status, revision, joined_at, removed_at, updated_at
          ) VALUES
            ('room-1', 'bot-1', 'active', 1, ${timestamp}, NULL, ${timestamp}),
            ('room-1', 'bot-2', 'active', 1, ${timestamp}, NULL, ${timestamp})
        `;

      // Active member cannot have removed_at; removed member must have removed_at.
      yield* Effect.flip(sql`
          INSERT INTO exodus_room_members (
            room_id, bot_id, status, revision, joined_at, removed_at, updated_at
          ) VALUES ('room-2', 'bot-1', 'active', 1, ${timestamp}, ${timestamp}, ${timestamp})
        `);
      yield* Effect.flip(sql`
          INSERT INTO exodus_room_members (
            room_id, bot_id, status, revision, joined_at, removed_at, updated_at
          ) VALUES ('room-2', 'bot-1', 'removed', 1, ${timestamp}, NULL, ${timestamp})
        `);

      // Cannot remove active coordinator without first switching coordinator_bot_id.
      yield* Effect.flip(sql`
          UPDATE exodus_room_members
          SET status = 'removed', removed_at = ${timestamp}, revision = 2, updated_at = ${timestamp}
          WHERE room_id = 'room-1' AND bot_id = 'bot-1'
        `);

      // Coordinator cannot be switched to a non-member, nor can revision/next_seq decrease.
      yield* Effect.flip(sql`
          UPDATE exodus_rooms SET coordinator_bot_id = 'bot-2', revision = 2 WHERE room_id = 'room-2'
        `);
      yield* Effect.flip(sql`
          UPDATE exodus_rooms SET revision = 0 WHERE room_id = 'room-1'
        `);

      // Switching coordinator to active member then removing former coordinator succeeds.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`
              UPDATE exodus_rooms
              SET coordinator_bot_id = 'bot-2', revision = 2, updated_at = ${timestamp}
              WHERE room_id = 'room-1'
            `;
          yield* sql`
              UPDATE exodus_room_members
              SET status = 'removed', removed_at = ${timestamp}, revision = 2, updated_at = ${timestamp}
              WHERE room_id = 'room-1' AND bot_id = 'bot-1'
            `;
        }),
      );

      expect(
        yield* sql`
            SELECT coordinator_bot_id, revision FROM exodus_rooms WHERE room_id = 'room-1'
          `,
      ).toEqual([{ coordinator_bot_id: "bot-2", revision: 2 }]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "enforces RoomMessage and RecipientDelivery uniqueness, constraints, and immutability triggers",
    () =>
      Effect.gen(function* () {
        const sql = yield* setup;
        yield* sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id,
            next_seq, revision, created_at, updated_at
          ) VALUES
            ('room-1', 'conv-room-1', 'Room One', 'bot-1', NULL, 1, 1, ${timestamp}, ${timestamp}),
            ('room-2', 'conv-room-2', 'Room Two', 'bot-1', NULL, 1, 1, ${timestamp}, ${timestamp})
        `;
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at
          ) VALUES
            ('src-r1-m1', 'room', 'room-1', 'room_message', 'room-1', 'msg-1',
             'user', NULL, 1, 'digest-1', 'committed', ${timestamp}),
            ('src-r1-m2', 'room', 'room-1', 'room_message', 'room-1', 'msg-2',
             'bot', 'bot-2', 1, 'digest-2', 'committed', ${timestamp}),
            ('src-r2-m1', 'room', 'room-2', 'room_message', 'room-2', 'msg-r2-1',
             'user', NULL, 1, 'digest-3', 'committed', ${timestamp})
        `;

        // Author kind/bot_id mismatch and cross-room SourceRef must fail.
        yield* Effect.flip(sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id,
            revision, publication_status, reply_to_message_id, mentions_json, body_text,
            created_at, updated_at
          ) VALUES (
            'msg-1', 'room-1', 1, 'bot', NULL, 'src-r1-m1',
            1, 'committed', NULL, '[]', 'Hello', ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id,
            revision, publication_status, reply_to_message_id, mentions_json, body_text,
            created_at, updated_at
          ) VALUES (
            'msg-1', 'room-1', 1, 'user', NULL, 'src-r2-m1',
            1, 'committed', NULL, '[]', 'Cross-room source', ${timestamp}, ${timestamp}
          )
        `);

        yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id,
            revision, publication_status, reply_to_message_id, mentions_json, body_text,
            created_at, updated_at
          ) VALUES (
            'msg-1', 'room-1', 1, 'user', NULL, 'src-r1-m1',
            1, 'committed', NULL, '[{"kind":"bot","botId":"bot-2"}]', 'Check logs',
            ${timestamp}, ${timestamp}
          )
        `;
        yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id,
            revision, publication_status, reply_to_message_id, mentions_json, body_text,
            native_thread_id, native_run_id, native_message_id, created_at, updated_at
          ) VALUES (
            'msg-r2-1', 'room-2', 1, 'user', NULL, 'src-r2-m1',
            1, 'committed', NULL, '[]', 'Room two message',
            NULL, NULL, NULL, ${timestamp}, ${timestamp}
          )
        `;

        // Duplicate (room_id, seq) and cross-room reply_to_message_id must fail.
        yield* Effect.flip(sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id,
            revision, publication_status, reply_to_message_id, mentions_json, body_text,
            created_at, updated_at
          ) VALUES (
            'msg-2', 'room-1', 1, 'bot', 'bot-2', 'src-r1-m2',
            1, 'publishing', NULL, '[]', 'Dup seq', ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id,
            revision, publication_status, reply_to_message_id, mentions_json, body_text,
            created_at, updated_at
          ) VALUES (
            'msg-2', 'room-1', 2, 'bot', 'bot-2', 'src-r1-m2',
            1, 'publishing', 'msg-r2-1', '[]', 'Cross-room reply', ${timestamp}, ${timestamp}
          )
        `);

        yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id,
            revision, publication_status, reply_to_message_id, mentions_json, body_text,
            native_thread_id, native_run_id, native_message_id, created_at, updated_at
          ) VALUES (
            'msg-2', 'room-1', 2, 'bot', 'bot-2', 'src-r1-m2',
            1, 'publishing', 'msg-1', '[]', 'Partial reply',
            'thread-room-1-bot-2', 'run-1', NULL, ${timestamp}, ${timestamp}
          )
        `;

        // Immutable message columns cannot be mutated after insert.
        yield* Effect.flip(sql`
          UPDATE exodus_room_messages SET room_id = 'room-2' WHERE message_id = 'msg-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_room_messages SET seq = 9 WHERE message_id = 'msg-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_room_messages SET source_id = 'src-r1-m2' WHERE message_id = 'msg-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_room_messages SET author_kind = 'system' WHERE message_id = 'msg-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_room_messages SET author_bot_id = 'bot-1' WHERE message_id = 'msg-1'
        `);

        // Interrupted status cannot return to publishing/committed.
        yield* sql`
          UPDATE exodus_room_messages SET publication_status = 'interrupted', revision = 2
          WHERE message_id = 'msg-2'
        `;
        yield* Effect.flip(sql`
          UPDATE exodus_room_messages SET publication_status = 'committed', revision = 3
          WHERE message_id = 'msg-2'
        `);

        // RecipientDelivery constraints: native_accepted requires native_thread_id, room_id must match message.
        const frozenInput = JSON.stringify({
          bindingGeneration: 1,
          modelSelection: { instanceId: "pi", model: "anthropic/claude-sonnet", effort: "high" },
          sources: [{ sourceId: "src-r1-m1", revision: 1 }],
        });
        yield* Effect.flip(sql`
          INSERT INTO exodus_recipient_deliveries (
            delivery_id, room_id, message_id, message_revision, recipient_bot_id,
            binding_id, binding_generation, command_id, status, frozen_input_json,
            native_thread_id, version, created_at, updated_at
          ) VALUES (
            'del-bad-native', 'room-1', 'msg-1', 1, 'bot-2',
            'bind-room-1-bot-2', 1, 'cmd-bad-native', 'native_accepted', ${frozenInput},
            NULL, 1, ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_recipient_deliveries (
            delivery_id, room_id, message_id, message_revision, recipient_bot_id,
            binding_id, binding_generation, command_id, status, frozen_input_json,
            version, created_at, updated_at
          ) VALUES (
            'del-cross-room', 'room-2', 'msg-1', 1, 'bot-2',
            'bind-room-1-bot-2', 1, 'cmd-cross-room', 'accepted', ${frozenInput},
            1, ${timestamp}, ${timestamp}
          )
        `);

        yield* sql`
          INSERT INTO exodus_recipient_deliveries (
            delivery_id, room_id, message_id, message_revision, recipient_bot_id,
            binding_id, binding_generation, command_id, status, frozen_input_json,
            version, created_at, updated_at
          ) VALUES (
            'del-1', 'room-1', 'msg-1', 1, 'bot-2',
            'bind-room-1-bot-2', 1, 'cmd-1', 'accepted', ${frozenInput},
            1, ${timestamp}, ${timestamp}
          )
        `;

        // Duplicate (message_id, recipient_bot_id) and immutable delivery targets must fail.
        yield* Effect.flip(sql`
          INSERT INTO exodus_recipient_deliveries (
            delivery_id, room_id, message_id, message_revision, recipient_bot_id,
            binding_id, binding_generation, command_id, status, frozen_input_json,
            version, created_at, updated_at
          ) VALUES (
            'del-dup', 'room-1', 'msg-1', 1, 'bot-2',
            'bind-room-1-bot-2', 1, 'cmd-dup', 'accepted', ${frozenInput},
            1, ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_recipient_deliveries SET room_id = 'room-2' WHERE delivery_id = 'del-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_recipient_deliveries SET message_id = 'msg-2' WHERE delivery_id = 'del-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_recipient_deliveries SET recipient_bot_id = 'bot-1' WHERE delivery_id = 'del-1'
        `);

        yield* sql`
          UPDATE exodus_recipient_deliveries
          SET status = 'native_accepted', native_thread_id = 'thread-room-1-bot-2',
              native_run_id = 'run-1', version = 2, updated_at = ${timestamp}
          WHERE delivery_id = 'del-1'
        `;
        expect(
          yield* sql`
            SELECT status, native_thread_id, version FROM exodus_recipient_deliveries WHERE delivery_id = 'del-1'
          `,
        ).toEqual([
          { status: "native_accepted", native_thread_id: "thread-room-1-bot-2", version: 2 },
        ]);
      }).pipe(Effect.provide(sqlite)),
  );
});
