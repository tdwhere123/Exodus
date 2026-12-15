import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Ordinary files survive their originating Bot. Never cascade user data from Bot deletion.
  yield* sql`CREATE TABLE exodus_workbench_documents (
    document_id TEXT PRIMARY KEY,
    owner_bot_id TEXT NOT NULL,
    title TEXT NOT NULL,
    project_id TEXT,
    project_root TEXT,
    pending_digest TEXT,
    updated_at TEXT NOT NULL,
    CHECK ((project_id IS NULL) = (project_root IS NULL))
  )`;
  yield* sql`CREATE UNIQUE INDEX workbench_personal_path ON exodus_workbench_documents(owner_bot_id,title) WHERE project_id IS NULL`;
  yield* sql`CREATE UNIQUE INDEX workbench_project_path ON exodus_workbench_documents(project_root,title) WHERE project_id IS NOT NULL`;
  yield* sql`CREATE TABLE exodus_workbench_shares (
    document_id TEXT NOT NULL REFERENCES exodus_workbench_documents(document_id) ON DELETE CASCADE,
    bot_id TEXT NOT NULL,
    project_revision INTEGER,
    PRIMARY KEY (document_id,bot_id)
  )`;
});
