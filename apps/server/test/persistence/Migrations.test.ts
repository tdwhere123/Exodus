import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { hasPendingMigrations, migrationManifest, runMigrations } from "../../src/persistence/Migrations.ts";
import preSquashSchema from "./testkit/pre-squash-sqlite-schema.json" with { type: "json" };

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

interface SchemaEntry {
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  readonly sql: string | null;
}

// Tokenize DDL so reflow does not obscure changes to SQL expressions or quoted strings.
const normalizeSchema = (rows: ReadonlyArray<SchemaEntry>) =>
  rows.map((entry) => ({
    ...entry,
    sql:
      entry.sql
        ?.match(
          /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|->>|->|<>|!=|==|>=|<=|\|\||[^\s]/g,
        )
        ?.join(" ") ?? null,
  }));

// The observation migration tests cover the deliberately revised tables and their new indexes.
const revisedObservationTables = new Set([
  "exodus_observation_baselines",
  "exodus_observation_changes",
  "exodus_observation_consumer_cursors",
  "exodus_observation_coverage_intervals",
  "exodus_observation_cursors",
  "exodus_observation_deliveries",
  "exodus_observation_entities",
  "exodus_observation_events",
  "exodus_observation_subscriptions",
]);

const unchangedSchema = (rows: ReadonlyArray<SchemaEntry>) =>
  normalizeSchema(
    rows.filter(
      ({ type, name, tbl_name }) =>
        !revisedObservationTables.has(tbl_name) ||
        (type !== "table" &&
          tbl_name !== "exodus_observation_changes" &&
          tbl_name !== "exodus_observation_baselines" &&
          tbl_name !== "exodus_observation_consumer_cursors" &&
          tbl_name !== "exodus_observation_entities" &&
          name !== "exodus_observation_events_append_change" &&
          name !== "exodus_observation_coverage_append_change"),
    ),
  );

const readHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map(({ migration_id, name }) => [migration_id, name] as const);
});

const readSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<SchemaEntry>`
    SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name
  `;
});

const seedObservationHistory = Effect.fn("MigrationTest.seedObservationHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES ('sub', 'webhook', 'target', 'credentials', 'filter', 'user_private', 'user',
      'active', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_cursors (
      subscription_id, cursor_value, coverage_mode, last_sync_at, version
    ) VALUES ('sub', 'cursor', 'full_catchup', ${now}, 1)
  `;
  yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode, created_at
    ) VALUES ('sub', 1, 0, 'full_catchup', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, revision, digest, publication_status, created_at
    ) VALUES ('source', 'user_private', 'user', 'environment_event', 'sub', 'event',
      'system', 1, 'digest', 'committed', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
      received_at, summary_title, payload_json, created_at
    ) VALUES ('event', 'sub', 'upstream-id', 'source', 1, ${now}, ${now}, 'Observed', '{}', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_correlations (
      correlation_id, event_id, target_kind, target_id, created_at
    ) VALUES ('correlation', 'event', 'issue', 'issue:1', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_rules (
      rule_id, subscription_id, executor_kind, workflow_name, creator_kind, action_json,
      status, version, created_at, updated_at
    ) VALUES ('rule', 'sub', 'deterministic_workflow', 'watch', 'user', ${JSON.stringify({
      schemaVersion: 1,
      executorKind: "deterministic_workflow",
      toolIds: [],
      audience: { kind: "user_private" },
      subject: "Inspect observation",
      params: {},
    })}, 'active', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
      event_ids_json, source_refs_json, status, created_at, updated_at
    ) VALUES ('delivery', 'sub', 'rule', 1, 'deterministic_execution', 'occurrence',
      '["event"]', '[{"sourceId":"source","revision":1}]', 'pending', ${now}, ${now})
  `;
});

describe("runMigrations", () => {
  it.effect("resumes the baselines after an interrupted migration sequence", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* hasPendingMigrations);
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 1 }), [
        [1, "EngineBaselineV2"],
      ]);
      assert.isTrue(yield* hasPendingMigrations);
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 2 }), [
        [2, "WorkflowsBaseline"],
      ]);
      assert.isTrue(yield* hasPendingMigrations);
      assert.deepStrictEqual(yield* runMigrations(), [
        [3, "ExodusBaseline"],
        [15, "ObservationTruthLedger"],
      ]);
      assert.isFalse(yield* hasPendingMigrations);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("recreates the final catalog of the surviving schema", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      assert.deepStrictEqual(yield* runMigrations(), migrationManifest);
      const schema = yield* readSchema;

      // The historical catalog and final DDL include automatic indexes, FTS shadow tables and the ledger.
      assert.deepStrictEqual(unchangedSchema(schema), unchangedSchema(preSquashSchema));
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      assert.deepStrictEqual(
        yield* sql`
          SELECT projection_name, schema_version, last_sequence
          FROM orchestration_v2_projection_metadata
        `,
        [{ projection_name: "thread-projections", schema_version: 1, last_sequence: 0 }],
      );

      // query_only rejects write transactions, including an unnecessary BEGIN IMMEDIATE.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
      assert.deepStrictEqual(
        yield* sql<SchemaEntry>`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`,
        schema,
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("upgrades populated observation history to the fresh catalog and backfills feed positions", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 3 });
      yield* seedObservationHistory();

      assert.deepStrictEqual(yield* runMigrations(), [[15, "ObservationTruthLedger"]]);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_keys`, [{ foreign_keys: 1 }]);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      const freshSchema = yield* Effect.gen(function* () {
        const fresh = yield* SqlClient.SqlClient;
        yield* fresh`PRAGMA foreign_keys = ON`;
        yield* runMigrations();
        return yield* readSchema;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));
      assert.deepStrictEqual(yield* readSchema, freshSchema);

      assert.deepStrictEqual(yield* sql`
        SELECT s.source_kind AS sourceKind, s.collection_generation AS subscriptionGeneration,
          e.source_id AS sourceId, e.collection_generation AS eventGeneration, c.cursor_value AS cursor,
          r.workflow_name AS workflow, d.status AS delivery, x.target_id AS correlation
        FROM exodus_observation_subscriptions s
        JOIN exodus_observation_events e USING (subscription_id)
        JOIN exodus_observation_cursors c USING (subscription_id)
        JOIN exodus_observation_rules r USING (subscription_id)
        JOIN exodus_observation_deliveries d ON d.rule_id = r.rule_id
        JOIN exodus_observation_correlations x ON x.event_id = e.event_id
      `, [{
        sourceKind: "webhook", subscriptionGeneration: 1, sourceId: "source", eventGeneration: 1,
        cursor: "cursor", workflow: "watch", delivery: "pending", correlation: "issue:1",
      }]);
      yield* sql`
        INSERT INTO exodus_observation_coverage_intervals (
          subscription_id, cursor_version, interval_ordinal, coverage_mode, created_at
        ) VALUES ('sub', 2, 0, 'latest_snapshot', ${now})
      `;
      assert.deepStrictEqual(yield* sql`
        SELECT sequence, event_id AS eventId, cursor_version AS cursorVersion
        FROM exodus_observation_changes ORDER BY sequence
      `, [
        { sequence: 1, eventId: "event", cursorVersion: null },
        { sequence: 2, eventId: null, cursorVersion: 1 },
        { sequence: 3, eventId: null, cursorVersion: 2 },
      ]);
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

  it.effect("rejects missing or conflicting baseline entries before writing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 1 });
      yield* sql`UPDATE effect_sql_migrations SET name = 'OrchestrationEvents' WHERE migration_id = 1`;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (3, 'ExodusBaseline')`;
      const before = yield* readHistory;
      const error = yield* Effect.flip(runMigrations());
      assert.include(error.message, "1_EngineBaselineV2 (recorded: OrchestrationEvents)");
      assert.include(error.message, "2_WorkflowsBaseline (recorded: nothing)");
      assert.deepStrictEqual(yield* readHistory, before);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'workflow_runs'`,
        [],
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("rejects the retired engine baseline before applying pending migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 1 });
      yield* sql`UPDATE effect_sql_migrations SET name = 'EngineBaseline' WHERE migration_id = 1`;
      yield* sql`PRAGMA query_only = ON`;
      const error = yield* Effect.flip(runMigrations());
      assert.include(error.message, "1_EngineBaselineV2 (recorded: EngineBaseline)");
      assert.deepStrictEqual(yield* readHistory, [[1, "EngineBaseline"]]);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'workflow_runs'`,
        [],
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("rejects retired migration IDs and names in a complete baseline ledger", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      for (const [id, name] of [
        [4, "UnexpectedMigrationName"],
        [14, "EngineReceiptProofAndOutboxOutcome"],
        [42, "ExodusAutomationGrantsAndDisclosure"],
      ] as const) {
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, ${name})`;
        yield* sql`PRAGMA query_only = ON`;
        const error = yield* Effect.flip(runMigrations());
        assert.include(error.message, "incompatible migration history");
        assert.include(error.message, `${id}_${name}`);
        const expected = [...migrationManifest, [id, name] as const].toSorted(
          ([left], [right]) => left - right,
        );
        assert.deepStrictEqual(yield* readHistory, expected);
        yield* sql`PRAGMA query_only = OFF`;
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${id}`;
      }
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("rolls back a baseline and its ledger entry when the foreign key check fails", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 1 });
      yield* sql`PRAGMA foreign_keys = OFF`;
      yield* sql`
        INSERT INTO scheduled_task_webhook_replay_keys (task_id, replay_key, delivery_id, expires_at)
        VALUES ('missing-task', 'replay-key', 'delivery', 1000)
      `;
      yield* sql`PRAGMA foreign_keys = ON`;

      const error = yield* Effect.flip(runMigrations());
      if (error._tag !== "MigrationError") return yield* Effect.die(error);
      assert.equal(error.kind, "Failed");
      assert.deepInclude(error.cause, {
        message: "Database migration detected 1 foreign key violation(s).",
      });
      assert.deepStrictEqual(yield* readHistory, [[1, "EngineBaselineV2"]]);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'workflow_runs'`,
        [],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_keys`, [{ foreign_keys: 1 }]);
    }).pipe(Effect.provide(sqlite)),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "../../src/persistence/Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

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

it.effect("validates receipt proofs and requires compatible terminal outbox outcomes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 1 });

    yield* sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
      ) VALUES ('cmd-no-proof', 'thread', 'thread', ${now}, 1, 'accepted', 'queue.resume')
    `;
    assert.deepEqual(yield* sql`SELECT result_proof_json FROM orchestration_command_receipts`, [
      { result_proof_json: null },
    ]);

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
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          available_at, created_at, updated_at
        ) VALUES (
          ${JSON.stringify([status, outcomeCode])}, 'cmd-no-proof', 'thread', 'provider-turn.start',
          '{}', ${status}, ${outcomeCode}, ${now}, ${now}, ${now}
        )
      `;
    }

    yield* Effect.flip(sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type, result_proof_json
      ) VALUES ('cmd-bad-proof', 'thread', 'th-1', ${now}, 2, 'accepted', NULL, 'queue.resume', '{}')
    `);
    yield* sql`
      INSERT INTO orchestration_command_receipts (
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
        INSERT INTO orchestration_v2_effect_outbox (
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
        AND tbl_name IN ('orchestration_command_receipts', 'orchestration_v2_effect_outbox')
        AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `;
    assert.deepEqual(
      indexes.map((row) => row.name),
      [
        "idx_orch_command_receipts_aggregate",
        "idx_orch_command_receipts_sequence",
        "orchestration_v2_effect_outbox_claim_idx",
        "orchestration_v2_effect_outbox_command_idx",
        "orchestration_v2_effect_outbox_thread_status_idx",
      ],
    );
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("uses the retained indexes for scheduled task reads", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 1 });
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
        model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
        created_at, updated_at, next_run_at, last_run_status, run_count
      ) VALUES ('task', 'Task', 'Review', 1, '{}', 'project', '{}', '{}', 'full-access', 'default',
                'user', 'web', ${now}, ${now}, ${now}, 'never', 0)
    `;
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
