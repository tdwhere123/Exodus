import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE exodus_execution_bindings
    ADD COLUMN environment_id TEXT NOT NULL DEFAULT 'local'
  `;
  yield* sql`
    CREATE TABLE exodus_bot_host_grants (
      bot_id TEXT NOT NULL REFERENCES exodus_bots(bot_id),
      environment_id TEXT NOT NULL CHECK (
        length(environment_id) > 0 AND environment_id <> 'local'
      ),
      project_id TEXT CHECK (project_id IS NULL OR length(project_id) > 0),
      project_key TEXT NOT NULL CHECK (project_key = COALESCE(project_id, '')),
      capability_ceiling_json TEXT NOT NULL CHECK (
        json_valid(capability_ceiling_json) AND json_type(capability_ceiling_json) = 'array'
      ),
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (bot_id, environment_id, project_key),
      CHECK ((revoked_at IS NOT NULL) = (status = 'revoked'))
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE exodus_ssh_managed_peers (
      connection_key TEXT PRIMARY KEY CHECK (length(connection_key) > 0),
      alias TEXT NOT NULL CHECK (length(trim(alias)) > 0),
      hostname TEXT NOT NULL CHECK (length(trim(hostname)) > 0),
      username TEXT,
      port INTEGER CHECK (port IS NULL OR (port >= 1 AND port <= 65535)),
      environment_id TEXT,
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT
  `;
});
