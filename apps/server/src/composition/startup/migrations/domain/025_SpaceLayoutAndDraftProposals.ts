import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_space_layout (
      scope_key TEXT PRIMARY KEY,
      revision INTEGER NOT NULL CHECK (revision >= 1),
      document_json TEXT NOT NULL CHECK (json_valid(document_json)),
      updated_at TEXT NOT NULL
    ) STRICT
  `;
  yield* sql`
    CREATE TABLE exodus_draft_proposals (
      proposal_id TEXT PRIMARY KEY,
      environment_id TEXT NOT NULL,
      resource_kind TEXT NOT NULL CHECK (resource_kind IN ('workspace_file', 'managed_document')),
      project_id TEXT,
      relative_path TEXT,
      cwd TEXT,
      document_id TEXT,
      base_digest TEXT NOT NULL CHECK (length(base_digest) = 64),
      patch TEXT,
      content TEXT,
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'user')),
      author_bot_id TEXT,
      author_label TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'stale')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (patch IS NOT NULL OR content IS NOT NULL),
      CHECK (
        (
          resource_kind = 'workspace_file'
          AND project_id IS NOT NULL
          AND relative_path IS NOT NULL
          AND cwd IS NOT NULL
          AND document_id IS NULL
        )
        OR (
          resource_kind = 'managed_document'
          AND document_id IS NOT NULL
          AND project_id IS NULL
          AND relative_path IS NULL
          AND cwd IS NULL
        )
      )
    ) STRICT
  `;
});
