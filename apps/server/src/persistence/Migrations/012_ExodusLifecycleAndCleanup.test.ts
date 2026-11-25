import { assert, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { hasPendingMigrations, runMigrations } from "../Migrations.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });

const seedBot = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, deletion_barrier_at, is_main, version,
      created_at, updated_at
    ) VALUES (
      'bot-1', 'Mint', 'sage', 'deleting', ${timestamp}, 0, 1, ${timestamp}, ${timestamp}
    )
  `;
});

it.effect(
  "creates strict lifecycle deletion job and step tables cleanly on upgrade from migration 11",
  () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 11 });
      assert.isTrue(yield* hasPendingMigrations);
      const applied = yield* runMigrations({ toMigrationInclusive: 12 });
      assert.deepStrictEqual(applied, [[12, "ExodusLifecycleAndCleanup"]]);
      assert.isFalse(yield* hasPendingMigrations);

      const sql = yield* SqlClient.SqlClient;
      const tables = yield* sql<{ name: string; sql: string }>`
        SELECT name, sql
        FROM sqlite_master
        WHERE type = 'table'
          AND name IN ('exodus_bot_deletion_jobs', 'exodus_bot_deletion_steps')
        ORDER BY name
      `;
      assert.deepStrictEqual(
        tables.map((row) => row.name),
        ["exodus_bot_deletion_jobs", "exodus_bot_deletion_steps"],
      );
      for (const table of tables) {
        expect(table.sql).toContain("STRICT");
      }

      const indexes = yield* sql<{ name: string }>`
        SELECT name
        FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'exodus_bot_deletion_jobs'
        ORDER BY name
      `;
      expect(indexes.map((row) => row.name)).toContain("idx_exodus_bot_deletion_jobs_status");
    }).pipe(Effect.provide(sqlite)),
);

it.effect("enforces STRICT, CHECK, UNIQUE, and FK constraints on deletion jobs and steps", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    yield* seedBot;
    const sql = yield* SqlClient.SqlClient;

    yield* sql`
      INSERT INTO exodus_bot_deletion_jobs (
        job_id, bot_id, barrier_at, status, last_error, started_at, updated_at, completed_at, version
      ) VALUES (
        'job-1', 'bot-1', ${timestamp}, 'barrier_active', NULL, ${timestamp}, ${timestamp}, NULL, 1
      )
    `;

    const allSteps = [
      "stop_active_runs",
      "cleanup_observation_rules",
      "cleanup_rich_content",
      "cleanup_persona",
      "cleanup_private_sessions",
      "cleanup_attachments_and_avatar",
      "cleanup_execution_snapshots",
      "finalize_tombstone",
    ] as const;

    for (const stepKind of allSteps) {
      yield* sql`
        INSERT INTO exodus_bot_deletion_steps (
          job_id, step_kind, status, attempts, detail_json, last_error, updated_at, completed_at
        ) VALUES (
          'job-1', ${stepKind}, 'pending', 0, NULL, NULL, ${timestamp}, NULL
        )
      `;
    }

    const duplicateBotJob = yield* Effect.exit(
      sql`
        INSERT INTO exodus_bot_deletion_jobs (
          job_id, bot_id, barrier_at, status, started_at, updated_at, version
        ) VALUES (
          'job-2', 'bot-1', ${timestamp}, 'cleaning', ${timestamp}, ${timestamp}, 1
        )
      `,
    );
    expect(duplicateBotJob._tag).toBe("Failure");

    const missingBotFk = yield* Effect.exit(
      sql`
        INSERT INTO exodus_bot_deletion_jobs (
          job_id, bot_id, barrier_at, status, started_at, updated_at, version
        ) VALUES (
          'job-orphan', 'bot-missing', ${timestamp}, 'barrier_active', ${timestamp}, ${timestamp}, 1
        )
      `,
    );
    expect(missingBotFk._tag).toBe("Failure");

    const invalidJobStatus = yield* Effect.exit(
      sql`
        UPDATE exodus_bot_deletion_jobs SET status = 'archived' WHERE job_id = 'job-1'
      `,
    );
    expect(invalidJobStatus._tag).toBe("Failure");

    const completedWithoutTimestamp = yield* Effect.exit(
      sql`
        UPDATE exodus_bot_deletion_jobs
        SET status = 'completed', completed_at = NULL
        WHERE job_id = 'job-1'
      `,
    );
    expect(completedWithoutTimestamp._tag).toBe("Failure");

    const strictVersionType = yield* Effect.exit(
      sql`
        UPDATE exodus_bot_deletion_jobs SET version = 'not-an-int' WHERE job_id = 'job-1'
      `,
    );
    expect(strictVersionType._tag).toBe("Failure");

    const invalidStepKind = yield* Effect.exit(
      sql`
        INSERT INTO exodus_bot_deletion_steps (
          job_id, step_kind, status, attempts, updated_at
        ) VALUES (
          'job-1', 'delete_external_files', 'pending', 0, ${timestamp}
        )
      `,
    );
    expect(invalidStepKind._tag).toBe("Failure");

    const missingJobStepFk = yield* Effect.exit(
      sql`
        INSERT INTO exodus_bot_deletion_steps (
          job_id, step_kind, status, attempts, updated_at
        ) VALUES (
          'job-missing', 'stop_active_runs', 'pending', 0, ${timestamp}
        )
      `,
    );
    expect(missingJobStepFk._tag).toBe("Failure");

    const invalidStepJson = yield* Effect.exit(
      sql`
        UPDATE exodus_bot_deletion_steps
        SET detail_json = '{not-json'
        WHERE job_id = 'job-1' AND step_kind = 'stop_active_runs'
      `,
    );
    expect(invalidStepJson._tag).toBe("Failure");

    const negativeAttempts = yield* Effect.exit(
      sql`
        UPDATE exodus_bot_deletion_steps
        SET attempts = -1
        WHERE job_id = 'job-1' AND step_kind = 'stop_active_runs'
      `,
    );
    expect(negativeAttempts._tag).toBe("Failure");

    const completedStepWithoutTimestamp = yield* Effect.exit(
      sql`
        UPDATE exodus_bot_deletion_steps
        SET status = 'completed', completed_at = NULL
        WHERE job_id = 'job-1' AND step_kind = 'stop_active_runs'
      `,
    );
    expect(completedStepWithoutTimestamp._tag).toBe("Failure");

    yield* sql`
      UPDATE exodus_bot_deletion_steps
      SET status = 'completed', attempts = 1, detail_json = '{"stoppedRuns":2}',
          updated_at = ${timestamp}, completed_at = ${timestamp}
      WHERE job_id = 'job-1' AND step_kind = 'stop_active_runs'
    `;
    const [updatedStep] = yield* sql<{ status: string; attempts: number }>`
      SELECT status, attempts FROM exodus_bot_deletion_steps
      WHERE job_id = 'job-1' AND step_kind = 'stop_active_runs'
    `;
    expect(updatedStep).toEqual({ status: "completed", attempts: 1 });
  }).pipe(Effect.provide(sqlite)),
);
