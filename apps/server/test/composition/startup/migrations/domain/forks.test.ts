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
      ('conv-main-2', 'main', 'bot-2', NULL, 1, ${timestamp}, ${timestamp}),
      ('conv-room-1', 'room', NULL, 'room-1', 1, ${timestamp}, ${timestamp}),
      ('conv-fork-1', 'fork', 'bot-1', NULL, 1, ${timestamp}, ${timestamp}),
      ('conv-fork-2', 'fork', 'bot-1', NULL, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES
      ('bind-main-1', 'conv-main-1', 'bot-1', 'bot_main', 1, 'proj-1',
       '/proj-1', 'thread-main-1', 'valid', 1, ${timestamp}, ${timestamp}),
      ('bind-room-1', 'conv-room-1', 'bot-1', 'room_member', 1, 'proj-1',
       '/proj-1', 'thread-room-1', 'valid', 1, ${timestamp}, ${timestamp}),
      ('bind-fork-1', 'conv-fork-1', 'bot-1', 'bot_fork', 1, 'proj-1',
       '/proj-1', 'thread-fork-1', 'valid', 1, ${timestamp}, ${timestamp}),
      ('bind-fork-2', 'conv-fork-2', 'bot-1', 'bot_fork', 1, NULL,
       '/scratch', 'thread-fork-2', 'valid', 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES
      ('src-fork-note', 'project', 'proj-1', 'thread_message', 'thread-fork-1', 'msg-fork-1',
       'bot', 'bot-1', 1, 'digest-fork', 'committed', ${timestamp}),
      ('src-main-ref', 'project', 'proj-1', 'thread_message', 'thread-main-1', 'msg-ref-1',
       'system', NULL, 1, 'digest-ref', 'committed', ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_handoff_evidence (
      handoff_id, conversation_id, source_binding_id, target_binding_id, reason,
      compaction_id, included_sources_json, excluded_sources_json,
      dropped_mixed_summary, summary_dropped_reason, created_at
    ) VALUES (
      'handoff-fork-2', 'conv-fork-2', 'bind-main-1', 'bind-fork-2', 'fork_summary_continuation',
      NULL, '[]', '[]', 0, NULL, ${timestamp}
    )
  `;
  return sql;
});

describe("Fork persistence", () => {
  it.effect(
    "enforces strict same-bot lineage, Room exclusion, model override pairing, and immutability",
    () =>
      Effect.gen(function* () {
        const sql = yield* setup;

        // Room conversations can never serve as a fork origin or target.
        yield* Effect.flip(sql`
          INSERT INTO exodus_forks (
            fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
            origin_cut_run_id, mode, project_id, binding_id, title, status, version, created_at, updated_at
          ) VALUES (
            'conv-fork-1', 'bot-1', 'conv-room-1', 'bind-room-1', 'thread-room-1',
            'run-1', 'native_fork', 'proj-1', 'bind-fork-1', 'Room fork', 'active', 1, ${timestamp}, ${timestamp}
          )
        `);

        // Cross-bot fork origin is rejected.
        yield* Effect.flip(sql`
          INSERT INTO exodus_forks (
            fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
            origin_cut_run_id, mode, project_id, binding_id, title, status, version, created_at, updated_at
          ) VALUES (
            'conv-fork-1', 'bot-2', 'conv-main-1', 'bind-main-1', 'thread-main-1',
            'run-1', 'native_fork', 'proj-1', 'bind-fork-1', 'Wrong bot', 'active', 1, ${timestamp}, ${timestamp}
          )
        `);

        // Paired model_override columns reject partial overrides.
        yield* Effect.flip(sql`
          INSERT INTO exodus_forks (
            fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
            origin_cut_run_id, mode, project_id, binding_id, model_override_provider_instance_id,
            title, status, version, created_at, updated_at
          ) VALUES (
            'conv-fork-1', 'bot-1', 'conv-main-1', 'bind-main-1', 'thread-main-1',
            'run-1', 'native_fork', 'proj-1', 'bind-fork-1', 'pi-instance-1',
            'Partial override', 'active', 1, ${timestamp}, ${timestamp}
          )
        `);

        // Native fork requires origin_cut_run_id; summary_continuation forbids origin_cut_run_id.
        yield* Effect.flip(sql`
          INSERT INTO exodus_forks (
            fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
            origin_cut_run_id, mode, project_id, binding_id, title, status, version, created_at, updated_at
          ) VALUES (
            'conv-fork-1', 'bot-1', 'conv-main-1', 'bind-main-1', 'thread-main-1',
            NULL, 'native_fork', 'proj-1', 'bind-fork-1', 'Missing cut', 'active', 1, ${timestamp}, ${timestamp}
          )
        `);

        yield* sql`
          INSERT INTO exodus_forks (
            fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
            origin_cut_run_id, origin_turn_item_id, origin_display_order, mode, project_id, binding_id,
            model_override_provider_instance_id, model_override_model, model_override_effort,
            handoff_id, title, status, version, created_at, updated_at
          ) VALUES
            ('conv-fork-1', 'bot-1', 'conv-main-1', 'bind-main-1', 'thread-main-1',
             'run-1', 'item-4', 3, 'native_fork', 'proj-1', 'bind-fork-1',
             'pi-1', 'sonnet-4', 'high', NULL, 'Native branch', 'active', 1, ${timestamp}, ${timestamp}),
            ('conv-fork-2', 'bot-1', 'conv-main-1', 'bind-main-1', 'thread-main-1',
             NULL, 'item-4', 3, 'summary_continuation', NULL, 'bind-fork-2',
             NULL, NULL, NULL, 'handoff-fork-2', 'Scratch exploration', 'active', 1, ${timestamp}, ${timestamp})
        `;

        // Mutable fields (model override, title, version) can update with version advance.
        yield* sql`
          UPDATE exodus_forks
          SET model_override_provider_instance_id = 'pi-2',
              model_override_model = 'opus-4',
              model_override_effort = 'medium',
              version = 2,
              updated_at = '2026-11-26T00:05:00.000Z'
          WHERE fork_conversation_id = 'conv-fork-2'
        `;

        // Immutable identity and lineage columns refuse mutation.
        for (const mutation of [
          sql`UPDATE exodus_forks SET bot_id = 'bot-2', version = 3 WHERE fork_conversation_id = 'conv-fork-2'`,
          sql`UPDATE exodus_forks SET origin_conversation_id = 'conv-fork-1', version = 3 WHERE fork_conversation_id = 'conv-fork-2'`,
          sql`UPDATE exodus_forks SET origin_binding_id = 'bind-fork-1', version = 3 WHERE fork_conversation_id = 'conv-fork-2'`,
          sql`UPDATE exodus_forks SET mode = 'native_fork', version = 3 WHERE fork_conversation_id = 'conv-fork-2'`,
        ]) {
          yield* Effect.flip(mutation);
        }

        // Bring-back records enforce binding alignment and strict immutability.
        yield* Effect.flip(sql`
          INSERT INTO exodus_fork_bring_backs (
            bring_back_id, fork_conversation_id, target_conversation_id, target_binding_id,
            cited_source_id, cited_source_revision, summary_text, created_source_id, created_at
          ) VALUES (
            'bb-bad', 'conv-fork-1', 'conv-main-1', 'bind-fork-1',
            'src-fork-note', 1, 'Invalid binding', 'src-main-ref', ${timestamp}
          )
        `);

        yield* sql`
          INSERT INTO exodus_fork_bring_backs (
            bring_back_id, fork_conversation_id, target_conversation_id, target_binding_id,
            cited_source_id, cited_source_revision, summary_text, created_source_id, created_at
          ) VALUES (
            'bb-1', 'conv-fork-1', 'conv-main-1', 'bind-main-1',
            'src-fork-note', 1, 'Verified root cause in parser', 'src-main-ref', ${timestamp}
          )
        `;

        yield* Effect.flip(sql`
          UPDATE exodus_fork_bring_backs SET summary_text = 'Tampered' WHERE bring_back_id = 'bb-1'
        `);
        yield* Effect.flip(sql`
          DELETE FROM exodus_fork_bring_backs WHERE bring_back_id = 'bb-1'
        `);

        const [forkRow] = yield* sql<{ readonly version: number; readonly mode: string }>`
          SELECT version, mode FROM exodus_forks WHERE fork_conversation_id = 'conv-fork-2'
        `;
        expect(forkRow).toEqual({ version: 2, mode: "summary_continuation" });
      }).pipe(Effect.provide(sqlite)),
  );
});
