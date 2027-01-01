import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";

it.effect("keeps a historical run unapproved and freezes a newly reviewed remote scope", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2027-01-01T00:00:00.000Z";
    yield* runMigrations({ toMigrationInclusive: 28 });
    yield* sql`INSERT INTO workflow_runs
      (run_id,workflow,version,engine_tag,idempotency_key,title,status,started_at,updated_at)
      VALUES('old','fixture',1,'fixture','old','Old workflow','completed',${at},${at})`;
    yield* sql`INSERT INTO workflow_steps(run_id,name,kind,status,started_at)
      VALUES('old','previous','agent','completed',${at})`;
    expect(yield* runMigrations()).toEqual([
      [29, "ReviewedWorkflowRemoteScope"],
      [30, "FileTaskReviews"],
    ]);
    expect(
      yield* sql`SELECT reviewed_remote_scope_json FROM workflow_runs WHERE run_id='old'`,
    ).toEqual([{ reviewed_remote_scope_json: null }]);
    expect(
      yield* sql`SELECT formal_remote_attempt_id FROM workflow_steps WHERE run_id='old'`,
    ).toEqual([{ formal_remote_attempt_id: null }]);

    // Only the real admission inserts a scope, not a migration or later UPDATE.
    const scope = JSON.stringify({ schemaVersion: 1, kind: "human_remote_read" });
    yield* sql`UPDATE workflow_runs SET reviewed_remote_scope_json=${scope} WHERE run_id='old'`.pipe(
      Effect.flip,
    );
    yield* sql`INSERT INTO workflow_runs
      (run_id,workflow,version,engine_tag,idempotency_key,title,status,started_at,updated_at,reviewed_remote_scope_json)
      VALUES('new','fixture',1,'fixture','new','New workflow','running',${at},${at},${scope})`;
    yield* sql`UPDATE workflow_runs SET status='completed' WHERE run_id='new'`;
    expect(
      yield* sql`SELECT status,reviewed_remote_scope_json FROM workflow_runs WHERE run_id='new'`,
    ).toEqual([{ status: "completed", reviewed_remote_scope_json: scope }]);
    yield* sql`UPDATE workflow_runs SET reviewed_remote_scope_json=NULL WHERE run_id='new'`.pipe(
      Effect.flip,
    );
    yield* sql`INSERT INTO workflow_steps(run_id,name,kind,status,started_at,formal_remote_attempt_id)
      VALUES('new','invalid','agent','running',${at},'unknown-attempt')`.pipe(Effect.flip);
    expect(yield* sql`PRAGMA foreign_key_check`).toEqual([]);
    expect(yield* runMigrations()).toEqual([]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
