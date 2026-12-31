import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Historical runs never acquire an approval by migration or by later editing.
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN reviewed_remote_scope_json TEXT
    CHECK (reviewed_remote_scope_json IS NULL OR
      (json_valid(reviewed_remote_scope_json) AND json_type(reviewed_remote_scope_json)='object'))`;
  yield* sql`CREATE TRIGGER workflow_reviewed_remote_scope_immutable
    BEFORE UPDATE OF reviewed_remote_scope_json ON workflow_runs
    WHEN NEW.reviewed_remote_scope_json IS NOT OLD.reviewed_remote_scope_json
    BEGIN
      SELECT RAISE(ABORT, 'Reviewed remote workflow scope is immutable');
    END`;
  yield* sql`ALTER TABLE workflow_steps ADD COLUMN formal_remote_attempt_id TEXT
    REFERENCES exodus_work_attempts(attempt_id) ON DELETE SET NULL`;
  yield* sql`CREATE UNIQUE INDEX workflow_formal_remote_attempt
    ON workflow_steps(formal_remote_attempt_id) WHERE formal_remote_attempt_id IS NOT NULL`;
});
