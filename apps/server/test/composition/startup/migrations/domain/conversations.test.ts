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
    ) VALUES ('bot-1', 'Orchid', 'sage', 'active', 1, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES
      ('conv-main', 'main', 'bot-1', NULL, 1, ${timestamp}, ${timestamp}),
      ('conv-other', 'fork', 'bot-1', NULL, 1, ${timestamp}, ${timestamp})
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES
      ('bind-seg-1', 'conv-main', 'bot-1', 'bot_main', 1, NULL,
       '/scratch', 'thread-seg-1', 'valid', 1, ${timestamp}, ${timestamp}),
      ('bind-seg-2', 'conv-main', 'bot-1', 'bot_main', 2, 'proj-1',
       '/proj-1', 'thread-seg-2', 'valid', 1, ${timestamp}, ${timestamp})
  `;
  return sql;
});

describe("Chapter anchors, compaction, and handoffs", () => {
  it.effect(
    "enforces chapter anchor constraints, kind checks, and tombstone/identity immutability",
    () =>
      Effect.gen(function* () {
        const sql = yield* setup;

        yield* sql`
          INSERT INTO exodus_chapter_anchors (
            anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
            kind, title, project_id, display_order, anchored_at, metadata_json,
            deleted_at, version, created_at, updated_at
          ) VALUES (
            'anchor-1', 'conv-main', 'bind-seg-1', 'thread-seg-1', 'item-1',
            'user_mark', 'Kickoff notes', NULL, 0, ${timestamp}, '{}',
            NULL, 1, ${timestamp}, ${timestamp}
          )
        `;

        // Nullable turn_item_id is allowed for binding-start markers.
        yield* sql`
          INSERT INTO exodus_chapter_anchors (
            anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
            kind, title, project_id, display_order, anchored_at, metadata_json,
            deleted_at, version, created_at, updated_at
          ) VALUES (
            'anchor-switch', 'conv-main', 'bind-seg-2', 'thread-seg-2', NULL,
            'project_switch', 'Project: proj-1', 'proj-1', 10, ${timestamp}, '{}',
            NULL, 1, ${timestamp}, ${timestamp}
          )
        `;

        // Invalid kind, negative display_order, invalid metadata_json, and blank title must fail.
        yield* Effect.flip(sql`
          INSERT INTO exodus_chapter_anchors (
            anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
            kind, title, project_id, display_order, anchored_at, metadata_json,
            version, created_at, updated_at
          ) VALUES (
            'anchor-bad-kind', 'conv-main', 'bind-seg-1', 'thread-seg-1', NULL,
            'invalid_kind', 'Bad', NULL, 0, ${timestamp}, '{}', 1, ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_chapter_anchors (
            anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
            kind, title, project_id, display_order, anchored_at, metadata_json,
            version, created_at, updated_at
          ) VALUES (
            'anchor-bad-order', 'conv-main', 'bind-seg-1', 'thread-seg-1', NULL,
            'user_mark', 'Bad order', NULL, -1, ${timestamp}, '{}', 1, ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_chapter_anchors (
            anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
            kind, title, project_id, display_order, anchored_at, metadata_json,
            version, created_at, updated_at
          ) VALUES (
            'anchor-bad-meta', 'conv-main', 'bind-seg-1', 'thread-seg-1', NULL,
            'user_mark', 'Bad meta', NULL, 1, ${timestamp}, '[]', 1, ${timestamp}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_chapter_anchors (
            anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
            kind, title, project_id, display_order, anchored_at, metadata_json,
            version, created_at, updated_at
          ) VALUES (
            'anchor-blank-title', 'conv-main', 'bind-seg-1', 'thread-seg-1', NULL,
            'user_mark', '   ', NULL, 1, ${timestamp}, '{}', 1, ${timestamp}, ${timestamp}
          )
        `);

        // Identity, kind, and tombstones cannot regress on update.
        yield* Effect.flip(sql`
          UPDATE exodus_chapter_anchors
          SET conversation_id = 'conv-other', version = 2
          WHERE anchor_id = 'anchor-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_chapter_anchors
          SET kind = 'date_boundary', version = 2
          WHERE anchor_id = 'anchor-1'
        `);
        yield* sql`
          UPDATE exodus_chapter_anchors
          SET deleted_at = ${timestamp}, version = 2, updated_at = ${timestamp}
          WHERE anchor_id = 'anchor-1'
        `;
        yield* Effect.flip(sql`
          UPDATE exodus_chapter_anchors
          SET deleted_at = NULL, version = 3
          WHERE anchor_id = 'anchor-1'
        `);

        expect(
          yield* sql`
            SELECT anchor_id, kind, deleted_at, version
            FROM exodus_chapter_anchors
            WHERE anchor_id = 'anchor-1'
          `,
        ).toEqual([
          {
            anchor_id: "anchor-1",
            kind: "user_mark",
            deleted_at: timestamp,
            version: 2,
          },
        ]);
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "enforces compaction record uniqueness/ordinal bounds and handoff evidence foreign keys",
    () =>
      Effect.gen(function* () {
        const sql = yield* setup;
        const constituents = JSON.stringify([
          { sourceId: "src-1", revision: 1 },
          { sourceId: "src-2", revision: 2 },
        ]);

        yield* sql`
          INSERT INTO exodus_compaction_records (
            compaction_id, conversation_id, binding_id, thread_id, settled_run_id,
            provider_thread_id, session_file, pi_entry_id, first_kept_entry_id,
            summary_text, covered_run_ordinal_from, covered_run_ordinal_to,
            constituent_sources_json, before_token_count, after_token_count, created_at
          ) VALUES (
            'comp-1', 'conv-main', 'bind-seg-1', 'thread-seg-1', 'run-3',
            'pi-thread-1', '/tmp/session.jsonl', 'entry-10', 'entry-11',
            'Summary of runs 1..3', 1, 3, ${constituents}, 180000, 22000, ${timestamp}
          )
        `;

        // Duplicate (binding_id, pi_entry_id) and inverted ordinal range must fail.
        yield* Effect.flip(sql`
          INSERT INTO exodus_compaction_records (
            compaction_id, conversation_id, binding_id, thread_id,
            provider_thread_id, pi_entry_id, summary_text,
            covered_run_ordinal_from, covered_run_ordinal_to,
            constituent_sources_json, created_at
          ) VALUES (
            'comp-dup', 'conv-main', 'bind-seg-1', 'thread-seg-1',
            'pi-thread-1', 'entry-10', 'Duplicate entry',
            1, 3, ${constituents}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_compaction_records (
            compaction_id, conversation_id, binding_id, thread_id,
            provider_thread_id, pi_entry_id, summary_text,
            covered_run_ordinal_from, covered_run_ordinal_to,
            constituent_sources_json, created_at
          ) VALUES (
            'comp-bad-range', 'conv-main', 'bind-seg-1', 'thread-seg-1',
            'pi-thread-1', 'entry-12', 'Bad ordinal range',
            4, 2, ${constituents}, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_compaction_records (
            compaction_id, conversation_id, binding_id, thread_id,
            provider_thread_id, pi_entry_id, summary_text,
            covered_run_ordinal_from, covered_run_ordinal_to,
            constituent_sources_json, created_at
          ) VALUES (
            'comp-bad-sources', 'conv-main', 'bind-seg-1', 'thread-seg-1',
            'pi-thread-1', 'entry-13', 'Non-array sources',
            1, 2, '{}', ${timestamp}
          )
        `);

        // Handoff evidence links source/target bindings and optional compaction record.
        yield* sql`
          INSERT INTO exodus_handoff_evidence (
            handoff_id, conversation_id, source_binding_id, target_binding_id, target_run_id,
            reason, compaction_id, included_sources_json, excluded_sources_json,
            dropped_mixed_summary, summary_dropped_reason, created_at, delivered_at
          ) VALUES (
            'handoff-1', 'conv-main', 'bind-seg-1', 'bind-seg-2', 'run-target-1',
            'project_switch_resume', 'comp-1', ${constituents}, '[]',
            0, NULL, ${timestamp}, ${timestamp}
          )
        `;

        // A runtime replay cannot claim a conversation binding or change the evidence identity.
        yield* sql`
          INSERT INTO exodus_handoff_evidence (
            context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at, payload_json
          ) VALUES ('handoff-1', 'thread-seg-1', 'thread-seg-2', 'fork', 'pending', ${timestamp}, '{}')
        `;
        yield* Effect.flip(sql`
          UPDATE exodus_handoff_evidence SET target_binding_id = 'bind-seg-2'
          WHERE context_transfer_id = 'handoff-1'
        `);
        yield* Effect.flip(sql`
          UPDATE exodus_handoff_evidence SET context_handoff_id = 'runtime-handoff'
          WHERE handoff_id = 'handoff-1'
        `);

        // Invalid reason, invalid dropped flag, or dangling compaction_id must fail.
        yield* Effect.flip(sql`
          INSERT INTO exodus_handoff_evidence (
            handoff_id, conversation_id, source_binding_id, target_binding_id,
            reason, compaction_id, created_at
          ) VALUES (
            'handoff-bad-reason', 'conv-main', 'bind-seg-1', 'bind-seg-2',
            'ad_hoc_reason', 'comp-1', ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_handoff_evidence (
            handoff_id, conversation_id, source_binding_id, target_binding_id,
            reason, compaction_id, dropped_mixed_summary, created_at
          ) VALUES (
            'handoff-bad-drop', 'conv-main', 'bind-seg-1', 'bind-seg-2',
            'restart_with_summary', 'comp-1', 2, ${timestamp}
          )
        `);
        yield* Effect.flip(sql`
          INSERT INTO exodus_handoff_evidence (
            handoff_id, conversation_id, source_binding_id, target_binding_id,
            reason, compaction_id, created_at
          ) VALUES (
            'handoff-bad-comp', 'conv-main', 'bind-seg-1', 'bind-seg-2',
            'restart_with_summary', 'comp-missing', ${timestamp}
          )
        `);

        expect(
          yield* sql`
            SELECT handoff_id, reason, compaction_id, dropped_mixed_summary
            FROM exodus_handoff_evidence
            WHERE handoff_id = 'handoff-1'
          `,
        ).toEqual([
          {
            handoff_id: "handoff-1",
            reason: "project_switch_resume",
            compaction_id: "comp-1",
            dropped_mixed_summary: 0,
          },
        ]);
      }).pipe(Effect.provide(sqlite)),
  );
});
