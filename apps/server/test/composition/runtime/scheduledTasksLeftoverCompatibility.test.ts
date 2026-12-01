import { assert, it } from "@effect/vitest";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { BotLifecycleParticipants } from "../../../src/bot/lifecycle/botLifecycleParticipants.ts";
import { layerBotLifecycleParticipants } from "../../../src/composition/runtime/botLifecycleParticipants.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const leftover = layerBotLifecycleParticipants.pipe(Layer.provideMerge(sqlite));

const seedLeftoverSchedule = Effect.fn("LeftoverSchedule.seed")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const at = "2026-08-01T00:00:00.000Z";
  yield* sql`
    INSERT INTO scheduled_tasks (
      task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
      workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
      created_by, creation_source, created_at, updated_at, last_run_status, run_count
    ) VALUES (
      'owned-schedule', 'Owned schedule', 'Run later', 1, '{}', 'project-kept', ${threadId},
      '{}', '{}', 'full-access', 'default', 'user', 'web', ${at}, ${at}, 'never', 0
    )
  `;
  yield* sql`
    INSERT INTO scheduled_task_webhook_deliveries (
      delivery_id, task_id, received_at, method, query, headers_json, body, body_bytes,
      body_truncated, outcome, signature_verified, missing_fields_json, rendered_prompt, error
    ) VALUES (
      'delivery-1', 'owned-schedule', ${at}, 'POST', '', '{}', '{}', 2, 0, 'accepted', 0, '[]',
      NULL, NULL
    )
  `;
  yield* sql`
    INSERT INTO scheduled_task_webhook_relay_deliveries (relay_delivery_id, task_id, seen_at)
    VALUES ('relay-1', 'owned-schedule', ${at})
  `;
  yield* sql`
    INSERT INTO scheduled_task_webhook_replay_keys (task_id, replay_key, delivery_id, expires_at)
    VALUES ('owned-schedule', 'replay-1', 'delivery-1', 1900000000000)
  `;
  yield* sql`
    INSERT INTO scheduled_task_webhook_pending (
      delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json
    ) VALUES ('pending-1', 'owned-schedule', 'key-1', 1900000000000, '{}', '{}', '[]')
  `;
});

it.effect("fresh install keeps leftover scheduled_tasks and webhook FK tables", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    const tables = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name LIKE 'scheduled%'
      ORDER BY name
    `;
    assert.deepEqual(
      tables.map(({ name }) => name),
      [
        "scheduled_task_webhook_deliveries",
        "scheduled_task_webhook_pending",
        "scheduled_task_webhook_relay_deliveries",
        "scheduled_task_webhook_replay_keys",
        "scheduled_tasks",
      ],
    );
    const fks = yield* sql<{ child: string; parent: string; fromCol: string }>`
      SELECT m.name AS child, fk."table" AS parent, fk."from" AS fromCol
      FROM sqlite_master AS m
      JOIN pragma_foreign_key_list(m.name) AS fk
      WHERE m.name IN (
        'scheduled_task_webhook_pending',
        'scheduled_task_webhook_replay_keys'
      )
      ORDER BY m.name
    `;
    assert.deepEqual(fks, [
      { child: "scheduled_task_webhook_pending", parent: "scheduled_tasks", fromCol: "task_id" },
      {
        child: "scheduled_task_webhook_replay_keys",
        parent: "scheduled_tasks",
        fromCol: "task_id",
      },
    ]);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("upgrade FK check reports leftover webhook children whose parent row is missing", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    yield* sql`PRAGMA foreign_keys = OFF`;
    yield* sql`
      INSERT INTO scheduled_task_webhook_replay_keys (task_id, replay_key, delivery_id, expires_at)
      VALUES ('missing-task', 'replay-key', 'delivery', 1000)
    `;
    yield* sql`PRAGMA foreign_keys = ON`;
    const violations = yield* sql<{ table: string }>`PRAGMA foreign_key_check`;
    assert.deepEqual(
      violations.map(({ table }) => table),
      ["scheduled_task_webhook_replay_keys"],
    );
  }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "botLifecycleParticipants deletes leftover scheduled_tasks and cascades webhook FKs",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`PRAGMA foreign_keys = ON`;
      const threadId = "thread-leftover";
      yield* seedLeftoverSchedule(threadId);
      const before = yield* sql<{ task_id: string; enabled: number }>`
      SELECT task_id, enabled FROM scheduled_tasks
    `;
      assert.deepEqual(before, [{ task_id: "owned-schedule", enabled: 1 }]);
      const participants = yield* BotLifecycleParticipants;
      yield* sql.withTransaction(
        participants.onDeleteInTx.cleanupScheduledTasks(
          [ThreadId.make(threadId)],
          "2026-12-01T00:00:00.000Z",
        ),
      );
      assert.deepEqual(yield* sql`SELECT task_id FROM scheduled_tasks`, []);
      assert.deepEqual(yield* sql`SELECT delivery_id FROM scheduled_task_webhook_deliveries`, []);
      assert.deepEqual(
        yield* sql`SELECT relay_delivery_id FROM scheduled_task_webhook_relay_deliveries`,
        [],
      );
      assert.deepEqual(yield* sql`SELECT replay_key FROM scheduled_task_webhook_replay_keys`, []);
      assert.deepEqual(yield* sql`SELECT delivery_id FROM scheduled_task_webhook_pending`, []);
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(leftover)),
);
