import { assert, describe, it } from "@effect/vitest";
import { formatBotLook, normalizeBotLook, parseBotLook } from "@exodus/contracts/bot";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  migrationManifest,
  runMigrations,
} from "../../../../src/composition/startup/migrations/Migrations.ts";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const now = "2026-11-26T00:00:00.000Z";
const validResultProofJson = JSON.stringify({
  schemaVersion: 1,
  commandType: "queue.resume",
  target: { kind: "thread", threadId: "th-1" },
  outcome: { kind: "resumed", resumedRunIds: ["run-1"] },
  queueVersion: 2,
  pauseVersion: 3,
  affectedRunIds: ["run-1"],
});

const readHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map(({ migration_id, name }) => [migration_id, name] as const);
});
it.effect(
  "retires reserve portraits once without touching Bot identity, conversations or custom uploads",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 20 });
      const bots = [
        ["current", "nila"],
        ["old-lan", "lan"],
        ["old-hugo", "look1:hugo:1101223"],
        ["custom", "https://example.test/lan"],
        ["other", "look1:mira:1101223"],
      ] as const;
      for (const [id, avatar] of bots) {
        yield* sql`INSERT INTO exodus_bots (bot_id,name,avatar,identity_color,lifecycle,version,created_at,updated_at)
        VALUES (${id},${id},${avatar},'green','active',1,${now},${now})`;
        yield* sql`INSERT INTO exodus_conversations (conversation_id,kind,bot_id,version,created_at,updated_at)
        VALUES (${id},'main',${id},1,${now},${now})`;
      }
      const before = yield* sql`SELECT * FROM exodus_conversations ORDER BY conversation_id`;
      yield* runMigrations();
      const rows = yield* sql<{
        bot_id: string;
        avatar: string;
        name: string;
        version: number;
      }>`SELECT bot_id, avatar, name, version FROM exodus_bots ORDER BY bot_id`;
      const avatars = Object.fromEntries(rows.map((row) => [row.bot_id, row.avatar]));
      assert.equal(avatars.current, "nila");
      assert.match(avatars["old-lan"]!, /^look4:nila:/);
      assert.equal(avatars["old-hugo"], "ellis");
      assert.equal(avatars.custom, "https://example.test/lan");
      assert.equal(avatars.other, "look1:mira:1101223");
      assert.isTrue(rows.every((row) => row.name === row.bot_id && row.version === 1));
      assert.deepEqual(
        yield* sql`SELECT * FROM exodus_conversations ORDER BY conversation_id`,
        before,
      );
      assert.deepEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(sqlite)),
);

it.effect("retains the retired Bot when every replacement is occupied", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 20 });
    const base = normalizeBotLook(parseBotLook("nila")!);
    for (const skin of [0, 1, 2]) {
      for (const color of [0, 5, 7, 8, 11, 12]) {
        for (const outfit of [19, 20, 21, 22, 23]) {
          const id = `occupied-${skin}-${color}-${outfit}`;
          const avatar = formatBotLook({ ...base, skin, color, outfit });
          yield* sql`INSERT INTO exodus_bots (bot_id,name,avatar,identity_color,lifecycle,version,created_at,updated_at)
            VALUES (${id},${id},${avatar},'green','active',1,${now},${now})`;
        }
      }
    }
    yield* sql`INSERT INTO exodus_bots (bot_id,name,avatar,identity_color,lifecycle,version,created_at,updated_at)
      VALUES ('old','retired','lan','green','active',1,${now},${now})`;
    yield* runMigrations();
    assert.deepEqual(yield* sql`SELECT name, avatar, version FROM exodus_bots WHERE bot_id='old'`, [
      { name: "retired", avatar: null, version: 1 },
    ]);
    assert.deepEqual(
      yield* sql`SELECT COUNT(DISTINCT avatar) AS n FROM exodus_bots WHERE bot_id LIKE 'occupied-%'`,
      [{ n: 90 }],
    );
  }).pipe(Effect.provide(sqlite)),
);

it.effect("preserves retry deadlines without inferring prior collection status on upgrade", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 11 });
    yield* sql`INSERT INTO exodus_observation_subscriptions (
      subscription_id,source_kind,target_key,credential_scope_key,filter_digest,
      owner_kind,owner_id,status,version,created_at,updated_at
    ) VALUES ('feed','external.news','https://example.org/feed','user:news','old',
      'user_private','user','active',1,${now},${now})`;
    yield* sql`INSERT INTO exodus_observation_collector_backoff
      (subscription_id,subscription_version,not_before_ms) VALUES ('feed',1,5000)`;
    yield* runMigrations();
    assert.deepStrictEqual(
      yield* sql`SELECT not_before_ms, last_attempt_at,last_success_at,failure
      FROM exodus_observation_collector_backoff WHERE subscription_id='feed'`,
      [{ not_before_ms: 5000, last_attempt_at: null, last_success_at: null, failure: null }],
    );
    assert.deepStrictEqual(yield* runMigrations(), []);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("enforces Bot skill and batch constraints", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    assert.deepStrictEqual(yield* runMigrations(), migrationManifest);
    assert.deepStrictEqual(yield* readHistory, migrationManifest);
    assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    assert.deepStrictEqual(yield* sql`PRAGMA foreign_keys`, [{ foreign_keys: 1 }]);

    const now = "2026-11-25T00:00:00.000Z";
    yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES ('bot:orchid', 'Orchid', 'green', 'active', 1, ${now}, ${now})
      `;
    yield* sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:orchid', 'pi_global:/skills/review/SKILL.md', 0, 1, ${now})
      `;
    const badSkillFk = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:missing', 'skill-1', 1, 1, ${now})
      `);
    assert.isDefined(badSkillFk);
    const badSkillBlank = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:orchid', '   ', 1, 1, ${now})
      `);
    assert.isDefined(badSkillBlank);
    const badSkillEnabled = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:orchid', 'skill-2', 2, 1, ${now})
      `);
    assert.isDefined(badSkillEnabled);

    yield* sql`
        INSERT INTO exodus_bot_batches (
          batch_request_id, initiator_kind, initiator_bot_id, initiator_binding_id, source_ref,
          created_at, updated_at
        ) VALUES ('batch-1', 'user', NULL, NULL, NULL, ${now}, ${now})
      `;
    yield* sql`
        INSERT INTO exodus_bot_batch_items (
          batch_request_id, item_key, item_index, item_digest, item_payload_json,
          status, bot_id, error_code, error_message, created_at, updated_at
        ) VALUES (
          'batch-1', 'item-1', 0, 'digest-1', '{}',
          'succeeded', 'bot:orchid', NULL, NULL, ${now}, ${now}
        )
      `;
    const revertSucceeded = yield* Effect.flip(sql`
        UPDATE exodus_bot_batch_items
        SET status = 'failed', bot_id = NULL, error_code = 'internal_error', error_message = 'err'
        WHERE batch_request_id = 'batch-1' AND item_key = 'item-1'
      `);
    assert.isDefined(revertSucceeded);

    yield* sql`PRAGMA query_only = ON`;
    assert.deepStrictEqual(yield* runMigrations(), []);
    assert.deepStrictEqual(yield* readHistory, migrationManifest);
  }).pipe(Effect.provide(sqlite)),
);
it.effect("validates receipt proofs and requires compatible terminal outbox outcomes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 1 });

    yield* sql`
      INSERT INTO exodus_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
      ) VALUES ('cmd-no-proof', 'thread', 'thread', ${now}, 1, 'accepted', 'queue.resume')
    `;
    assert.deepEqual(
      yield* sql`SELECT result_proof_json FROM exodus_command_receipts WHERE command_id IS NOT NULL`,
      [{ result_proof_json: null }],
    );

    for (const [status, outcomeCode] of [
      ["pending", null],
      ["running", null],
      ["succeeded", "succeeded"],
      ["failed", "failed"],
      ["failed", "denied"],
      ["failed", "unreadable"],
      ["cancelled", "cancelled"],
      ["cancelled", "denied"],
      ["cancelled", "unknown_native_effect"],
    ] as const) {
      yield* sql`
        INSERT INTO exodus_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          available_at, created_at, updated_at
        ) VALUES (
          ${JSON.stringify([status, outcomeCode])}, 'cmd-no-proof', 'thread', 'provider-turn.start',
          '{}', ${status}, ${outcomeCode}, ${now}, ${now}, ${now}
        )
      `;
    }

    yield* Effect.flip(sql`
      INSERT INTO exodus_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type, result_proof_json
      ) VALUES ('cmd-bad-proof', 'thread', 'th-1', ${now}, 2, 'accepted', NULL, 'queue.resume', '{}')
    `);
    yield* sql`
      INSERT INTO exodus_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type, result_proof_json
      ) VALUES ('cmd-good-proof', 'thread', 'th-1', ${now}, 3, 'accepted', NULL, 'queue.resume', ${validResultProofJson})
    `;

    for (const [status, outcomeCode] of [
      ["pending", "failed"],
      ["running", "succeeded"],
      ["succeeded", null],
      ["succeeded", "failed"],
      ["failed", null],
      ["failed", "unknown_native_effect"],
      ["cancelled", null],
      ["cancelled", "unreadable"],
    ] as const) {
      yield* Effect.flip(sql`
        INSERT INTO exodus_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          'eff-invalid', 'cmd-no-proof', 'th-1', 'provider-turn.start', '{}', ${status}, ${outcomeCode},
          0, ${now}, ${now}, ${now}
        )
      `);
    }

    const indexes = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'index'
        AND tbl_name IN ('exodus_command_receipts', 'exodus_effect_outbox')
        AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `;
    assert.deepEqual(
      indexes.map((row) => row.name),
      [
        "exodus_command_receipts_attempt_idx",
        "exodus_effect_outbox_claim_idx",
        "exodus_effect_outbox_command_idx",
        "exodus_effect_outbox_thread_status_idx",
        "idx_exodus_command_receipts_aggregate",
        "idx_exodus_command_receipts_sequence",
      ],
    );
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("fresh v010 schema omits all retired scheduled_tasks tables and indexes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 1 });
    const tables = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name LIKE 'scheduled_task%'
      ORDER BY name
    `;
    const indexes = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'index' AND (name LIKE 'idx_scheduled_task%' OR name LIKE 'idx_webhook_%')
      ORDER BY name
    `;
    assert.deepEqual(tables, []);
    assert.deepEqual(indexes, []);
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

describe("migration 018 conversation read cursors", () => {
  it.effect("enforces read cursor integrity and monotonicity", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`PRAGMA foreign_keys = ON`;

      yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
          ) VALUES ('bot-1', 'Bot One', 'green', 'active', NULL, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES
            ('conv-main', 'main', 'bot-1', NULL, 1, ${now}, ${now}),
            ('conv-room', 'room', NULL, 'room-1', 1, ${now}, ${now}),
            ('conv-fork', 'fork', 'bot-1', NULL, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
            thread_id, status, version, created_at, updated_at
          ) VALUES (
            'bind-1', 'conv-main', 'bot-1', 'bot_main', 1, NULL, '/workspace',
            'th-main-1', 'valid', 1, ${now}, ${now}
          )
        `;
      yield* sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
          ) VALUES ('room-1', 'conv-room', 'Room One', 'bot-1', NULL, 3, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-rmsg-2', 'room', 'room-1', 'room_message', 'room-1', 'rmsg-2',
            'bot', 'bot-1', 1, 'digest-2', 'committed', ${now}, NULL
          )
        `;
      yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
            publication_status, mentions_json, body_text, created_at, updated_at
          ) VALUES (
            'rmsg-2', 'room-1', 2, 'bot', 'bot-1', 'src-rmsg-2', 1,
            'committed', '[]', 'Hello room', ${now}, ${now}
          )
        `;

      // Valid Main row with timeline anchor and read-ahead JSON
      yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-main', 'main', 'bind-1', 'item-1',
            'msg-1', 1000, '[{"bindingId":"bind-1","turnItemId":"item-2","messageId":"msg-2"}]',
            NULL, NULL, NULL, '[]',
            'web-1', 1, ${now}, ${now}
          )
        `;

      // Valid Room row starting at watermark 0 (pre-commit watermark + read-ahead)
      yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-room', 'room', NULL, NULL,
            NULL, NULL, '[]',
            'room-1', 0, NULL, '[2]',
            'desktop-1', 1, ${now}, ${now}
          )
        `;

      // Reject cross-kind field mixing (CHECK constraint)
      const mixedInsertError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-fork', 'fork', 'bind-1', 'item-3',
            NULL, 2000, '[]',
            'room-1', 1, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(mixedInsertError);

      // Reject unknown conversation target (FOREIGN KEY / trigger)
      const missingTargetError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-missing', 'main', NULL, NULL,
            NULL, NULL, '[]',
            NULL, NULL, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(missingTargetError);

      // Reject binding belonging to another conversation (BEFORE INSERT trigger)
      const foreignBindingError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-fork', 'fork', 'bind-1', 'item-1',
            NULL, 1000, '[]',
            NULL, NULL, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(foreignBindingError);

      // Reject mismatched conversation kind (FOREIGN KEY on (conversation_id, conversation_kind))
      const wrongKindError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-fork', 'main', NULL, NULL,
            NULL, NULL, '[]',
            NULL, NULL, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(wrongKindError);

      // Reject immutable column update and version / room_committed_seq regression (BEFORE UPDATE trigger)
      const immutableKindError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET conversation_kind = 'fork', cursor_version = 2
          WHERE conversation_id = 'conv-main'
        `.pipe(Effect.flip);
      assert.isDefined(immutableKindError);

      const sameVersionError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET cursor_version = 1
          WHERE conversation_id = 'conv-main'
        `.pipe(Effect.flip);
      assert.isDefined(sameVersionError);

      yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET room_committed_seq = 2, room_message_id = 'rmsg-2', room_read_ahead_seqs_json = '[]',
              cursor_version = 2, updated_at = ${now}
          WHERE conversation_id = 'conv-room'
        `;

      const versionRegressionError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET cursor_version = 1, updated_at = ${now}
          WHERE conversation_id = 'conv-room'
        `.pipe(Effect.flip);
      assert.isDefined(versionRegressionError);

      const roomSeqRegressionError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET room_committed_seq = 1, cursor_version = 3, updated_at = ${now}
          WHERE conversation_id = 'conv-room'
        `.pipe(Effect.flip);
      assert.isDefined(roomSeqRegressionError);
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(sqlite)),
  );
});

describe("migration 019 worker dispatch and automation reports", () => {
  it.effect("enforces current work, grant-request, and report constraints", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations();

      yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
          ) VALUES ('bot-1', 'Bot One', 'green', 'active', NULL, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES ('conv-main', 'main', 'bot-1', NULL, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
            thread_id, status, version, created_at, updated_at
          ) VALUES (
            'bind-main', 'conv-main', 'bot-1', 'bot_main', 1, NULL, '/workspace',
            'th-main-1', 'valid', 1, ${now}, ${now}
          )
        `;
      yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-bot-priv', 'bot_private', 'bot-1', 'thread_message', 'th-main-1', 'msg-1',
            'bot', 'bot-1', 1, 'digest-1', 'committed', ${now}, NULL
          )
        `;
      // User-initiated work items are rejected in the release baseline.
      const userOriginError = yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_initiator_kind, origin_audience_json, responsible_bot_id,
            status, version, created_at, updated_at
          ) VALUES (
            'work-user-rejected', 'Disallowed', 'Done', 'conv-main', 'bind-main',
            'user', '{"kind":"bot_private","botId":"bot-1"}', 'bot-1',
            'open', 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(userOriginError);

      // Rejected status, causal lineage, and project_grant_approval waiting reason are valid.
      yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_initiator_kind, origin_initiator_bot_id, origin_audience_json, responsible_bot_id,
            project_id, status, waiting_reason, causal_root_id, causal_depth, version, created_at, updated_at
          ) VALUES (
            'work-grant-wait', 'Grant check', 'Done', 'conv-main', 'bind-main',
            'bot', 'bot-1', '{"kind":"bot_private","botId":"bot-1"}', 'bot-1',
            'proj-1', 'waiting', 'project_grant_approval', 'root-1', 1, 1, ${now}, ${now}
          )
        `;
      yield* sql`
          UPDATE exodus_work_items
          SET status = 'rejected', waiting_reason = NULL, rejection_reason = 'Grant denied',
              version = 2, updated_at = ${now}
          WHERE work_item_id = 'work-grant-wait'
        `;

      const resurrectRejectedError = yield* sql`
          UPDATE exodus_work_items
          SET status = 'running', rejection_reason = NULL, version = 3, updated_at = ${now}
          WHERE work_item_id = 'work-grant-wait'
        `.pipe(Effect.flip);
      assert.isDefined(resurrectRejectedError);

      // Project grant request constraints & triggers
      yield* sql`
          INSERT INTO exodus_project_grant_requests (
            request_id, target_kind, bot_id, project_id, conversation_id, work_item_id,
            status, pending_payload_json, reason, decided_at, version, created_at, updated_at
          ) VALUES (
            'grant-req-1', 'worker_dispatch', 'bot-1', 'proj-1', 'conv-main', 'work-grant-wait',
            'pending', '{"goal":"Grant check"}', NULL, NULL, 1, ${now}, ${now}
          )
        `;
      const duplicatePendingError = yield* sql`
          INSERT INTO exodus_project_grant_requests (
            request_id, target_kind, bot_id, project_id, conversation_id, work_item_id,
            status, pending_payload_json, reason, decided_at, version, created_at, updated_at
          ) VALUES (
            'grant-req-2', 'worker_dispatch', 'bot-1', 'proj-1', 'conv-main', 'work-grant-wait',
            'pending', NULL, NULL, NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(duplicatePendingError);

      yield* sql`
          UPDATE exodus_project_grant_requests
          SET status = 'rejected', reason = 'Denied', decided_at = ${now}, version = 2, updated_at = ${now}
          WHERE request_id = 'grant-req-1'
        `;
      const mutateTerminalGrantError = yield* sql`
          UPDATE exodus_project_grant_requests
          SET status = 'approved', version = 3, updated_at = ${now}
          WHERE request_id = 'grant-req-1'
        `.pipe(Effect.flip);
      assert.isDefined(mutateTerminalGrantError);

      // Observation rule report target + automation_report source + report constraints
      yield* sql`
          INSERT INTO exodus_observation_subscriptions (
            subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
            owner_kind, owner_id, status, version, created_at, updated_at
          ) VALUES ('sub-report', 'webhook', 'target', 'creds', 'all', 'user_private', 'user', 'active', 1, ${now}, ${now})
        `;
      const botWorkerRuleAction = JSON.stringify({
        schemaVersion: 1,
        executorKind: "bot_worker",
        toolIds: [],
        audience: { kind: "user_private" },
        subject: "Inspect observation",
        params: {},
      });
      yield* sql`
          INSERT INTO exodus_observation_rules (
            rule_id, subscription_id, executor_kind, responsible_bot_id, report_target_conversation_id,
            creator_kind, action_json, coalesce_window_ms, offline_catchup_enabled,
            max_wakes_per_window, quota_window_ms, status, version, created_at, updated_at
          ) VALUES (
            'rule-report', 'sub-report', 'bot_worker', 'bot-1', 'conv-main',
            'user', ${botWorkerRuleAction}, 0, 0, 1, 60000, 'active', 1, ${now}, ${now}
          )
        `;
      yield* sql`
          INSERT INTO exodus_observation_deliveries (
            delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
            event_ids_json, source_refs_json, status, created_at, updated_at
          ) VALUES (
            'del-report-1', 'sub-report', 'rule-report', 1, 'worker_execution', 'ck-1',
            '[]', '[]', 'admitted', ${now}, ${now}
          )
        `;
      yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-report-1', 'bot_private', 'bot-1', 'automation_report', 'rule-report', 'report-1',
            'system', NULL, 1, 'digest-report-1', 'committed', ${now}, NULL
          )
        `;
      yield* sql`
          INSERT INTO exodus_automation_reports (
            report_id, rule_id, delivery_id, work_item_id, target_conversation_id, responsible_bot_id,
            author_label, source_id, source_revision, delivery_status, title, summary,
            body_markdown, evidence_refs_json, withheld_reason, version, created_at, updated_at
          ) VALUES (
            'report-1', 'rule-report', 'del-report-1', 'work-grant-wait', 'conv-main', 'bot-1',
            'Watcher', 'src-report-1', 1, 'delivered', 'Check Complete', 'Clean run',
            '# Clean run', '[]', NULL, 1, ${now}, ${now}
          )
        `;
      const duplicateReportError = yield* sql`
          INSERT INTO exodus_automation_reports (
            report_id, rule_id, delivery_id, work_item_id, target_conversation_id, responsible_bot_id,
            author_label, source_id, source_revision, delivery_status, title, summary,
            body_markdown, evidence_refs_json, withheld_reason, version, created_at, updated_at
          ) VALUES (
            'report-2', 'rule-report', 'del-report-1', 'work-grant-wait', 'conv-main', 'bot-1',
            'Watcher', 'src-report-1', 1, 'withheld_disclosure', 'Dup', 'Dup',
            '# Dup', '[]', 'Denied', 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(duplicateReportError);
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(sqlite)),
  );
});

it.effect(
  "retires native title notifications without dropping generation work or its receipt",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 2 });
      yield* sql`INSERT INTO exodus_command_receipts
      (command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type)
      VALUES ('rename', 'thread', 'thread', ${now}, 1, 'accepted', 'thread.metadata.update')`;
      for (const type of ["provider-session.apply-thread-title", "thread-title.generate"]) {
        yield* sql`INSERT INTO exodus_effect_outbox
        (effect_id, command_id, thread_id, effect_type, payload_json, status, available_at, created_at, updated_at)
        VALUES (${type}, 'rename', 'thread', ${type}, '{}', 'pending', ${now}, ${now}, ${now})`;
      }
      yield* runMigrations();
      assert.deepEqual(yield* sql`SELECT effect_type FROM exodus_effect_outbox`, [
        { effect_type: "thread-title.generate" },
      ]);
      assert.deepEqual(
        yield* sql`SELECT status FROM exodus_command_receipts WHERE command_id = 'rename'`,
        [{ status: "accepted" }],
      );
      assert.deepEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "migrates historical Scratch pseudo-projects to native scratch threads idempotently while preserving history",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 4 });

      // Seed a historical Scratch pseudo-project and a real user project at schema v4.
      const scratchProjectId = "project:legacy-scratch";
      const realProjectId = "project:real-workspace";
      const scratchThreadId = "thread:legacy-scratch-1";
      const realThreadId = "thread:real-1";
      yield* sql`
        INSERT INTO exodus_projects (
          project_id, title, workspace_root, default_model_selection_json, scripts_json,
          created_at, updated_at
        ) VALUES
          (${scratchProjectId}, 'No project', '/tmp/exodus-home/scratch', NULL, '[]', ${now}, ${now}),
          (${realProjectId}, 'Real App', '/Users/dev/real-app', NULL, '[]', ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_threads (thread_id, payload_json) VALUES
          (${scratchThreadId}, ${JSON.stringify({
            id: scratchThreadId,
            projectId: scratchProjectId,
            title: "Quick scratch note",
            providerInstanceId: "pi",
            runtimeMode: "full-access",
            interactionMode: "default",
            createdAt: now,
            updatedAt: now,
          })}),
          (${realThreadId}, ${JSON.stringify({
            id: realThreadId,
            projectId: realProjectId,
            title: "Feature work",
            providerInstanceId: "pi",
            runtimeMode: "full-access",
            interactionMode: "default",
            createdAt: now,
            updatedAt: now,
          })})
      `;
      yield* sql`
        INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('run:scratch-1', ${scratchThreadId}, 1, 'pi', 'completed', ${now}, '{}')
      `;
      // A name or path alone cannot prove that a user project was a placeholder.
      yield* sql`
        INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
        VALUES ('bot:legacy-scratch', 'Legacy', '#000000', 'active', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, bot_id, kind, generation, project_id, cwd, thread_id, status, version, created_at, updated_at
        ) VALUES ('binding:legacy-scratch', 'bot:legacy-scratch', 'ephemeral_worker', 1, NULL,
          '/tmp/exodus-home/scratch', ${scratchThreadId}, 'valid', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json, search_text
        ) VALUES (
          'msg:scratch-1', ${scratchThreadId}, 'run:scratch-1', NULL, 'user', 0, ${now}, ${now}, '{}', 'Keep my scratch history'
        )
      `;

      // Apply Migration #5 (NativeThreadWorkspace).
      const applied = yield* runMigrations({ toMigrationInclusive: 5 });
      assert.deepStrictEqual(applied, [[5, "NativeThreadWorkspace"]]);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);

      // Historical Scratch thread becomes native scratch (project_id IS NULL, workspace_kind = 'scratch').
      const threads = yield* sql<{
        readonly thread_id: string;
        readonly workspace_kind: string;
        readonly project_id: string | null;
        readonly workspace_json: string;
      }>`
        SELECT thread_id, workspace_kind, project_id, json_extract(payload_json, '$.workspace') AS workspace_json
        FROM exodus_threads
        ORDER BY thread_id
      `;
      assert.deepStrictEqual(threads, [
        {
          thread_id: scratchThreadId,
          workspace_kind: "scratch",
          project_id: null,
          workspace_json: JSON.stringify({ kind: "scratch" }),
        },
        {
          thread_id: realThreadId,
          workspace_kind: "project",
          project_id: realProjectId,
          workspace_json: JSON.stringify({ kind: "project", projectId: realProjectId }),
        },
      ]);

      // Unreferenced Scratch pseudo-project is deleted; real project stays intact.
      const projects = yield* sql<{ readonly project_id: string }>`
        SELECT project_id FROM exodus_projects ORDER BY project_id
      `;
      assert.deepStrictEqual(projects, [{ project_id: realProjectId }]);

      // Runs & messages on the migrated Scratch thread are preserved intact.
      assert.deepStrictEqual(
        yield* sql`SELECT run_id, thread_id FROM exodus_runs WHERE thread_id = ${scratchThreadId}`,
        [{ run_id: "run:scratch-1", thread_id: scratchThreadId }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT message_id, search_text AS text FROM exodus_messages WHERE thread_id = ${scratchThreadId}`,
        [{ message_id: "msg:scratch-1", text: "Keep my scratch history" }],
      );

      // CHECK constraint rejects mismatched workspace_kind / project_id combinations.
      const badScratchWithProject = yield* Effect.flip(sql`
        INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
          'thread:bad-scratch',
          ${JSON.stringify({
            id: "thread:bad-scratch",
            projectId: realProjectId,
            workspace: { kind: "scratch" },
            title: "Invalid",
            providerInstanceId: "pi",
            runtimeMode: "full-access",
            interactionMode: "default",
            createdAt: now,
            updatedAt: now,
          })}
        )
      `);
      assert.isDefined(badScratchWithProject);
      const badProjectWithoutId = yield* Effect.flip(sql`
        INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
          'thread:bad-project',
          ${JSON.stringify({
            id: "thread:bad-project",
            projectId: null,
            workspace: { kind: "project", projectId: "" },
            title: "Invalid",
            providerInstanceId: "pi",
            runtimeMode: "full-access",
            interactionMode: "default",
            createdAt: now,
            updatedAt: now,
          })}
        )
      `);
      assert.isDefined(badProjectWithoutId);

      // Apply Migration #6 (RoomSnapshotIndexes) and verify new indexes.
      const applied6 = yield* runMigrations({ toMigrationInclusive: 6 });
      assert.deepStrictEqual(applied6, [[6, "RoomSnapshotIndexes"]]);
      const snapshotIndexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'exodus_recipient_deliveries_status_idx',
            'exodus_room_messages_publishing_idx'
          )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        snapshotIndexes.map((row) => row.name),
        ["exodus_recipient_deliveries_status_idx", "exodus_room_messages_publishing_idx"],
      );

      assert.deepStrictEqual(yield* runMigrations(), migrationManifest.slice(6));
      // Re-running migrations is completely idempotent.
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
    }).pipe(Effect.provide(sqlite)),
);
