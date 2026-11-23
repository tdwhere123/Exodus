import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_binding_source_dependencies (
      binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      project_id TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (project_id, binding_id)
    ) STRICT, WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE exodus_execution_snapshots (
      snapshot_id TEXT NOT NULL PRIMARY KEY,
      snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
      binding_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.bindingId'))
        VIRTUAL NOT NULL REFERENCES exodus_execution_bindings(binding_id),
      binding_generation INTEGER GENERATED ALWAYS AS (json_extract(snapshot_json, '$.bindingGeneration'))
        VIRTUAL NOT NULL CHECK (binding_generation >= 1),
      thread_id TEXT GENERATED ALWAYS AS (json_extract(snapshot_json, '$.t3ThreadId')) VIRTUAL NOT NULL,
      run_id TEXT UNIQUE,
      CHECK (snapshot_id IS json_extract(snapshot_json, '$.snapshotId'))
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_execution_snapshots_binding_idx
    ON exodus_execution_snapshots (binding_id, binding_generation, snapshot_id)
  `;
  yield* sql`
    CREATE INDEX exodus_execution_snapshots_thread_idx
    ON exodus_execution_snapshots (thread_id, snapshot_id)
  `;
  // A run can report adoption again after a resume. Keep the earlier observations.
  yield* sql`
    CREATE TABLE exodus_execution_adoptions (
      observation_id INTEGER PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES exodus_execution_snapshots(run_id),
      adoption_json TEXT NOT NULL CHECK (json_valid(adoption_json)),
      CHECK (run_id IS json_extract(adoption_json, '$.runId'))
    ) STRICT
  `;
  yield* sql`
    CREATE INDEX exodus_execution_adoptions_run_idx
    ON exodus_execution_adoptions (run_id, observation_id)
  `;
});
