import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const now = "2026-11-26T00:00:00.000Z";

it.effect("installs six strict observation tables on a fresh database", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    const tables = yield* sql<{ name: string; strict: number }>`
      SELECT name, strict FROM pragma_table_list
      WHERE type = 'table' AND name LIKE 'exodus_observation_%' ORDER BY name
    `;
    assert.deepEqual(
      tables,
      ["correlations", "cursors", "deliveries", "events", "rules", "subscriptions"].map((name) => ({
        name: `exodus_observation_${name}`,
        strict: 1,
      })),
    );
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("replaces the earlier due index during upgrade and preserves scheduled rows", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 9 });
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
        model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
        created_at, updated_at, next_run_at, last_run_status, run_count
      ) VALUES ('task', 'Task', 'Review', 1, '{}', 'project', '{}', '{}', 'full-access', 'default',
                'user', 'web', ${now}, ${now}, ${now}, 'never', 0)
    `;
    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 10 }), [
      [10, "ExodusObservation"],
    ]);
    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 10 }), []);
    assert.deepEqual(yield* sql`SELECT task_id, next_run_at FROM scheduled_tasks`, [
      { task_id: "task", next_run_at: now },
    ]);
    assert.deepEqual(
      yield* sql`SELECT name FROM pragma_index_info('idx_scheduled_tasks_due') ORDER BY seqno`,
      [{ name: "next_run_at" }, { name: "task_id" }],
    );
    const duePlan = yield* sql<{ detail: string }>`
      EXPLAIN QUERY PLAN SELECT task_id FROM scheduled_tasks
      WHERE enabled = 1 AND next_run_at IS NOT NULL AND last_run_status <> 'running'
        AND next_run_at <= ${now} AND (next_run_at, task_id) > (${now}, 'a')
      ORDER BY next_run_at, task_id LIMIT 10
    `;
    const listPlan = yield* sql<{ detail: string }>`
      EXPLAIN QUERY PLAN SELECT task_id, created_at FROM scheduled_tasks WHERE created_at = ${now} AND task_id > 'a'
      UNION ALL SELECT task_id, created_at FROM scheduled_tasks WHERE created_at < ${now}
      ORDER BY created_at DESC, task_id ASC LIMIT 10
    `;
    const projectPlan = yield* sql<{ detail: string }>`
      EXPLAIN QUERY PLAN SELECT task_id FROM scheduled_tasks WHERE project_id = 'project'
      ORDER BY updated_at DESC, task_id DESC LIMIT 10
    `;
    for (const [plan, index] of [
      [duePlan, "idx_scheduled_tasks_due"],
      [listPlan, "idx_scheduled_tasks_list"],
      [projectPlan, "idx_scheduled_tasks_project_updated"],
    ] as const) {
      assert.isTrue(
        plan.some(({ detail }) => detail.includes(index)),
        JSON.stringify(plan),
      );
      assert.isFalse(
        plan.some(({ detail }) => detail.includes("TEMP B-TREE")),
        JSON.stringify(plan),
      );
    }
  }).pipe(Effect.provide(sqlite)),
);

it.effect("enforces audience, cursor, executor, and relationship constraints in SQLite", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* runMigrations();
    const sub = {
      subscription_id: "sub",
      source_kind: "webhook",
      target_key: "hook",
      credential_scope_key: "user",
      filter_digest: "filter",
      owner_kind: "user_private",
      owner_id: "user",
      project_id: null,
      status: "active",
      version: 1,
      created_at: now,
      updated_at: now,
    } as const;
    for (const patch of [
      { owner_id: "another-user" },
      { owner_kind: "project", owner_id: "project", project_id: "wrong" },
      { owner_kind: "project", owner_id: "project" },
      { owner_kind: "bot_private", owner_id: "missing-bot" },
      { exclusive_bot_id: "missing-bot" },
      { schedule_json: "broken" },
    ]) {
      yield* Effect.flip(
        sql`INSERT INTO exodus_observation_subscriptions ${sql.insert({ ...sub, ...patch })}`,
      );
    }
    yield* sql`INSERT INTO exodus_observation_subscriptions ${sql.insert(sub)}`;
    for (const reason of [null, "   ", "\t\n"]) {
      yield* Effect.flip(sql`
        INSERT INTO exodus_observation_cursors (subscription_id, coverage_mode, gap_reason, last_sync_at, version)
        VALUES ('sub', 'history_gap', ${reason}, ${now}, 1)
      `);
    }
    yield* sql`
      INSERT INTO exodus_observation_cursors (subscription_id, coverage_mode, gap_reason, last_sync_at, version)
      VALUES ('sub', 'history_gap', 'expired history', ${now}, 1)
    `;
    yield* Effect.flip(
      sql`UPDATE exodus_observation_cursors SET coverage_mode = 'latest_snapshot'`,
    );
    yield* sql`
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES ('bot', 'Mint', 'green', 'active', 1, ${now}, ${now})
    `;
    const rule = {
      rule_id: "rule",
      subscription_id: "sub",
      executor_kind: "deterministic_workflow",
      workflow_name: "workflow",
      responsible_bot_id: null,
      status: "active",
      version: 1,
      created_at: now,
      updated_at: now,
    } as const;
    for (const patch of [
      { workflow_name: null },
      { workflow_name: " " },
      { responsible_bot_id: "bot" },
      { executor_kind: "bot_conversation", workflow_name: null },
      { executor_kind: "bot_worker", workflow_name: null },
      { executor_kind: "bot_worker", workflow_name: null, responsible_bot_id: "missing-bot" },
      { subscription_id: "missing-subscription" },
    ]) {
      yield* Effect.flip(
        sql`INSERT INTO exodus_observation_rules ${sql.insert({ ...rule, ...patch })}`,
      );
    }
    yield* sql`INSERT INTO exodus_observation_rules ${sql.insert(rule)}`;
    yield* sql`INSERT INTO exodus_observation_subscriptions ${sql.insert({ ...sub, subscription_id: "other" })}`;
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_deliveries (
        delivery_id, subscription_id, rule_id, channel, coalesce_key, event_ids_json,
        source_refs_json, status, created_at, updated_at
      ) VALUES ('delivery', 'other', 'rule', 'deterministic_execution', 'key', '[]', '[]', 'pending', ${now}, ${now})
    `);
    yield* Effect.flip(sql`
      INSERT INTO exodus_observation_events (
        event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
        received_at, summary_title, payload_json, created_at
      ) VALUES ('event', 'sub', 'key', 'missing-source', 1, ${now}, ${now}, 'Fact', '{}', ${now})
    `);
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);
