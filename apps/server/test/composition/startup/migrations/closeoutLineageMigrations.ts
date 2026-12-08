import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The other lineage's 24–26, copied from closeout/desktop so this branch can open a
// database that already ran 27 with the combined manifest. That branch is not edited.

export const SourceChangeSequence = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_source_refs)`;
  if (!columns.some(({ name }) => name === "change_seq")) {
    yield* sql`ALTER TABLE exodus_source_refs ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 0`;
  }
  if (!columns.some(({ name }) => name === "updated_at")) {
    yield* sql`ALTER TABLE exodus_source_refs ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`;
  }

  yield* sql`
    WITH ordered AS (
      SELECT source_id, ROW_NUMBER() OVER (ORDER BY created_at, source_id) AS seq
      FROM exodus_source_refs
      WHERE change_seq = 0
    )
    UPDATE exodus_source_refs
    SET change_seq = (
          SELECT seq FROM ordered WHERE ordered.source_id = exodus_source_refs.source_id
        ),
        updated_at = CASE
          WHEN updated_at <> '' THEN updated_at
          ELSE COALESCE(deleted_at, created_at)
        END
    WHERE change_seq = 0
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS exodus_source_change_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      next_seq INTEGER NOT NULL CHECK (next_seq >= 0)
    ) STRICT
  `;
  yield* sql`
    INSERT INTO exodus_source_change_counter (id, next_seq)
    SELECT 1, COALESCE(MAX(change_seq), 0) FROM exodus_source_refs
    WHERE NOT EXISTS (SELECT 1 FROM exodus_source_change_counter WHERE id = 1)
  `;

  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_source_refs_assign_change_seq
    AFTER INSERT ON exodus_source_refs
    WHEN NEW.change_seq = 0
    BEGIN
      UPDATE exodus_source_change_counter SET next_seq = next_seq + 1 WHERE id = 1;
      UPDATE exodus_source_refs
      SET change_seq = (SELECT next_seq FROM exodus_source_change_counter WHERE id = 1),
          updated_at = CASE WHEN NEW.updated_at <> '' THEN NEW.updated_at ELSE NEW.created_at END
      WHERE source_id = NEW.source_id;
    END
  `;
  yield* sql`
    CREATE TRIGGER IF NOT EXISTS exodus_source_refs_bump_change_seq
    AFTER UPDATE OF revision, digest, publication_status, metadata_json, deleted_at, updated_at
    ON exodus_source_refs
    WHEN NEW.change_seq = OLD.change_seq
    BEGIN
      UPDATE exodus_source_change_counter SET next_seq = next_seq + 1 WHERE id = 1;
      UPDATE exodus_source_refs
      SET change_seq = (SELECT next_seq FROM exodus_source_change_counter WHERE id = 1),
          updated_at = CASE
            WHEN NEW.updated_at <> OLD.updated_at AND NEW.updated_at <> '' THEN NEW.updated_at
            WHEN NEW.deleted_at IS NOT OLD.deleted_at AND NEW.deleted_at IS NOT NULL THEN NEW.deleted_at
            ELSE NEW.updated_at
          END
      WHERE source_id = NEW.source_id;
    END
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS exodus_source_refs_owner_change_idx
    ON exodus_source_refs(owner_kind, owner_id, change_seq)
  `;
});

export const SpaceLayoutAndDraftProposals = Effect.gen(function* () {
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

export const DraftProposalApplyClaim = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE exodus_draft_proposals_next (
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
      status TEXT NOT NULL CHECK (status IN ('pending', 'applying', 'applied', 'rejected', 'stale')),
      claim_digest TEXT,
      claim_revision TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (patch IS NOT NULL OR content IS NOT NULL),
      CHECK (
        (status = 'applying' AND claim_digest IS NOT NULL AND length(claim_digest) = 64)
        OR (status <> 'applying' AND claim_digest IS NULL)
      ),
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
  yield* sql`
    INSERT INTO exodus_draft_proposals_next (
      proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
      base_digest, patch, content, author_kind, author_bot_id, author_label, status, claim_digest,
      claim_revision, created_at, updated_at
    )
    SELECT proposal_id, environment_id, resource_kind, project_id, relative_path, cwd, document_id,
      base_digest, patch, content, author_kind, author_bot_id, author_label, status, NULL,
      NULL, created_at, updated_at
    FROM exodus_draft_proposals
  `;
  yield* sql`DROP TABLE exodus_draft_proposals`;
  yield* sql`ALTER TABLE exodus_draft_proposals_next RENAME TO exodus_draft_proposals`;
});
