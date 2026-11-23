import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const timestamp = "2025-03-04T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations({ toMigrationInclusive: 111 });
  return sql;
});

const seedBot = Effect.fn("ExodusMigrationTest.seedBot")(function* (botId: string, main = false) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES (${botId}, 'Orchid', 'blue', 'active', ${main ? 1 : 0}, 1, ${timestamp}, ${timestamp})
  `;
});

describe("Exodus domain migration", () => {
  it.effect("migrates an empty database and registers replay on the shared event log", () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      const tables = yield* sql<{ name: string }>`
        SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name GLOB 'exodus_*'
        ORDER BY name
      `;
      expect(tables.map(({ name }) => name)).toEqual([
        "exodus_bot_project_grants",
        "exodus_bots",
        "exodus_command_receipts",
        "exodus_conversations",
        "exodus_current_bindings",
        "exodus_execution_bindings",
        "exodus_source_refs",
      ]);
      expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
      expect(yield* runMigrations({ toMigrationInclusive: 111 })).toEqual([]);
      expect(
        yield* sql`
        SELECT name, partial FROM pragma_index_list('orchestration_events')
        WHERE name = 'idx_orchestration_events_exodus_sequence'
      `,
      ).toEqual([{ name: "idx_orchestration_events_exodus_sequence", partial: 1 }]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("enforces Bot ownership, one Main, and irreversible deletion barriers", () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      yield* seedBot("bot-1", true);
      yield* Effect.flip(seedBot("other-main", true));

      const grant = (botId: string) => sql`
        INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
        VALUES (${botId}, 'project-1', 'active', 1, ${timestamp}, ${timestamp})
      `;
      yield* grant("bot-1");
      yield* Effect.flip(grant("missing-bot"));
      yield* Effect.flip(grant("bot-1"));
      yield* sql`
        UPDATE exodus_bot_project_grants SET status = 'revoked', revision = 2 WHERE bot_id = 'bot-1'
      `;
      expect(yield* sql`SELECT status, revision FROM exodus_bot_project_grants`).toEqual([
        { status: "revoked", revision: 2 },
      ]);

      const main = (conversationId: string) => sql`
        INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
        VALUES (${conversationId}, 'main', 'bot-1', 1, ${timestamp}, ${timestamp})
      `;
      yield* main("main-1");
      yield* Effect.flip(main("main-2"));
      yield* Effect.flip(sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = 'bot-1'`);
      yield* sql`
        UPDATE exodus_bots SET lifecycle = 'deleting', is_main = 0, deletion_barrier_at = ${timestamp}
        WHERE bot_id = 'bot-1'
      `;
      yield* Effect.flip(sql`
        UPDATE exodus_bots SET lifecycle = 'active', deletion_barrier_at = NULL WHERE bot_id = 'bot-1'
      `);
      yield* sql`UPDATE exodus_bots SET lifecycle = 'deleted' WHERE bot_id = 'bot-1'`;
      expect(yield* sql`SELECT lifecycle, deletion_barrier_at FROM exodus_bots`).toEqual([
        { lifecycle: "deleted", deletion_barrier_at: timestamp },
      ]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("switches a versioned current pointer and enforces distinct Room member scopes", () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      yield* seedBot("bot-1");
      yield* seedBot("bot-2");
      yield* sql`
        INSERT INTO exodus_conversations
          (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
        VALUES
          ('main-1', 'main', 'bot-1', NULL, 1, ${timestamp}, ${timestamp}),
          ('room-conversation', 'room', NULL, 'room-1', 1, ${timestamp}, ${timestamp})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings
          (binding_id, conversation_id, bot_id, kind, generation, project_id,
            cwd, thread_id, status, version, created_at, updated_at)
        VALUES
          ('main-old', 'main-1', 'bot-1', 'bot_main', 1, NULL,
            '/scratch', 'thread-old', 'valid', 1, ${timestamp}, ${timestamp}),
          ('main-new', 'main-1', 'bot-1', 'bot_main', 2, 'project-1',
            '/project', 'thread-new', 'valid', 1, ${timestamp}, ${timestamp}),
          ('room-scratch', 'room-conversation', 'bot-1', 'room_member', 1, NULL,
            '/scratch', 'thread-scratch', 'valid', 1, ${timestamp}, ${timestamp}),
          ('room-other', 'room-conversation', 'bot-1', 'room_member', 2, NULL,
            '/scratch', 'thread-other', 'valid', 1, ${timestamp}, ${timestamp}),
          ('room-project', 'room-conversation', 'bot-1', 'room_member', 3, 'project-1',
            '/project', 'thread-project', 'valid', 1, ${timestamp}, ${timestamp})
      `;
      yield* Effect.flip(
        sql`UPDATE exodus_execution_bindings SET bot_id = 'bot-2' WHERE binding_id = 'main-old'`,
      );
      yield* Effect.flip(
        sql`UPDATE exodus_execution_bindings SET status = 'invalidated' WHERE binding_id = 'main-old'`,
      );
      yield* sql`
        INSERT INTO exodus_current_bindings
          (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
        VALUES
          ('main-old', 'main-1', 'bot-1', 'bot_main', NULL, 1, ${timestamp}),
          ('room-scratch', 'room-conversation', 'bot-1', 'room_member', NULL, 1, ${timestamp}),
          ('room-project', 'room-conversation', 'bot-1', 'room_member', 'project-1', 1, ${timestamp})
      `;
      yield* Effect.flip(sql`
        INSERT INTO exodus_current_bindings
          (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
        VALUES ('room-other', 'room-conversation', 'bot-1', 'room_member', NULL, 1, ${timestamp})
      `);
      yield* Effect.flip(sql`
        UPDATE exodus_current_bindings SET scope_project_id = 'wrong-project' WHERE binding_id = 'room-project'
      `);
      yield* sql`
        UPDATE exodus_current_bindings SET binding_id = 'main-new', version = 2
        WHERE conversation_id = 'main-1' AND version = 1
      `;
      expect(
        yield* sql`
        SELECT binding_id, version FROM exodus_current_bindings WHERE conversation_id = 'main-1'
      `,
      ).toEqual([{ binding_id: "main-new", version: 2 }]);
      expect(
        yield* sql`SELECT thread_id FROM exodus_execution_bindings WHERE binding_id = 'main-old'`,
      ).toEqual([{ thread_id: "thread-old" }]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("retains one stable revisioned source and prevents tombstone revival", () =>
    Effect.gen(function* () {
      const sql = yield* setup;
      yield* seedBot("bot-1");
      const source = (sourceId: string, roomId: string) => sql`
        INSERT INTO exodus_source_refs
          (source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
           author_kind, author_bot_id, revision, digest, publication_status, created_at)
        VALUES
          (${sourceId}, 'room', ${roomId}, 'room_message', 'room-1', 'message-1',
           'bot', 'bot-1', 1, 'digest-1', 'committed', ${timestamp})
      `;
      yield* source("source-1", "room-1");
      yield* Effect.flip(sql`SELECT rowid FROM exodus_source_refs`);
      yield* Effect.flip(source("second-source", "room-1"));
      yield* Effect.flip(sql`UPDATE exodus_source_refs SET owner_id = 'another-room'`);
      yield* Effect.flip(sql`UPDATE exodus_source_refs SET digest = 'digest-2'`);
      yield* sql`UPDATE exodus_source_refs SET revision = 2, digest = 'digest-2'`;
      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${timestamp}`;
      yield* Effect.flip(sql`UPDATE exodus_source_refs SET deleted_at = NULL`);
      yield* Effect.flip(sql`DELETE FROM exodus_source_refs WHERE source_id = 'source-1'`);
      const replace = (id: string) => sql`
        INSERT OR REPLACE INTO exodus_source_refs
          (source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
           author_kind, author_bot_id, revision, digest, publication_status, created_at)
        VALUES
          (${id}, 'room', 'room-1', 'room_message', 'room-1', 'message-1',
           'bot', 'bot-1', 2, 'digest-2', 'committed', ${timestamp})
      `;
      yield* Effect.flip(replace("source-1"));
      yield* Effect.flip(replace("replacement-id"));
      expect(
        yield* sql`SELECT revision, digest, deleted_at FROM exodus_source_refs WHERE source_id = 'source-1'`,
      ).toEqual([{ revision: 2, digest: "digest-2", deleted_at: timestamp }]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("upgrades the previous migration head and protects request and receipt keys", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 110 });
      yield* sql`INSERT INTO workflow_marks (run_id, name, count) VALUES ('existing-run', 'mark', 2)`;
      expect(yield* runMigrations({ toMigrationInclusive: 111 })).toEqual([
        [111, "ExodusDomainFoundation"],
      ]);
      expect(yield* sql`SELECT count FROM workflow_marks WHERE run_id = 'existing-run'`).toEqual([
        { count: 2 },
      ]);

      const receipt = (requestId: string, receiptId: string, outcome: string) => sql`
        INSERT INTO exodus_command_receipts
          (request_id, receipt_id, command, request_digest, payload_hash, outcome_json, created_at)
        VALUES (${requestId}, ${receiptId}, 'bot.create', 'request-digest', 'payload-hash', ${outcome}, ${timestamp})
      `;
      const outcome = JSON.stringify({ kind: "success", value: null });
      yield* receipt("request-1", "receipt-1", outcome);
      yield* Effect.flip(receipt("request-1", "receipt-2", outcome));
      yield* Effect.flip(receipt("request-2", "receipt-1", outcome));
      yield* Effect.flip(receipt("request-2", "receipt-2", "{}"));
      yield* receipt(
        "request-2",
        "receipt-2",
        JSON.stringify({ kind: "error", error: { _tag: "permission_denied" } }),
      );
      expect(
        yield* sql`
        SELECT outcome_json FROM exodus_command_receipts WHERE request_id = 'request-1'
      `,
      ).toEqual([{ outcome_json: outcome }]);
    }).pipe(Effect.provide(sqlite)),
  );
});
