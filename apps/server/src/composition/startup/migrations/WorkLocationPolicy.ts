import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

const workLocationPolicyDdl = [
  `CREATE TABLE exodus_work_location_policies (
    conversation_id TEXT PRIMARY KEY REFERENCES exodus_conversations(conversation_id),
    version INTEGER NOT NULL CHECK(version >= 1),
    locked INTEGER NOT NULL CHECK(locked IN (0,1)),
    environment_id TEXT, canonical_cwd TEXT,
    CHECK ((locked = 0 AND environment_id IS NULL AND canonical_cwd IS NULL)
      OR (locked = 1 AND environment_id IS NOT NULL AND canonical_cwd IS NOT NULL AND length(environment_id) > 0 AND length(canonical_cwd) > 0))
  ) STRICT`,
  `INSERT INTO exodus_work_location_policies SELECT conversation_id, 1, 0, NULL, NULL
    FROM exodus_conversations`,
  `CREATE TRIGGER exodus_work_location_policy_initialize AFTER INSERT ON exodus_conversations
    BEGIN INSERT INTO exodus_work_location_policies VALUES (NEW.conversation_id, 1, 0, NULL, NULL); END`,
  `CREATE TABLE exodus_work_location_confirmations (
    confirmation_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES exodus_work_location_policies(conversation_id),
    lock_version INTEGER NOT NULL,
    binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id),
    binding_version INTEGER NOT NULL,
    grant_revision INTEGER,
    environment_id TEXT NOT NULL, canonical_cwd TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('write','execute','worker')),
    operation_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT, resource_id TEXT,
    approved_by TEXT NOT NULL
  ) STRICT`,
] as const;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const ddl of workLocationPolicyDdl) yield* sql.unsafe(ddl);
});
