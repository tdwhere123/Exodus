import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE exodus_personal_read_folders (
    scope_id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id) ON DELETE CASCADE,
    root_path TEXT NOT NULL,
    device TEXT NOT NULL,
    inode TEXT NOT NULL,
    birthtime INTEGER,
    status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(environment_id, bot_id, root_path)
  ) STRICT`;
  yield* sql`CREATE TABLE exodus_binding_personal_read_dependencies (
    scope_id TEXT NOT NULL REFERENCES exodus_personal_read_folders(scope_id) ON DELETE CASCADE,
    binding_id TEXT NOT NULL REFERENCES exodus_execution_bindings(binding_id) ON DELETE CASCADE,
    scope_revision INTEGER NOT NULL CHECK (scope_revision >= 1),
    recorded_at TEXT NOT NULL,
    PRIMARY KEY(scope_id, binding_id, scope_revision)
  ) STRICT, WITHOUT ROWID`;
  yield* sql`CREATE INDEX idx_personal_read_binding ON exodus_binding_personal_read_dependencies(binding_id)`;
});
