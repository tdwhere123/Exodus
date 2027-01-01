import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Frozen review content is never a transferable approval.
  yield* sql`CREATE TABLE exodus_file_task_reviews (
    review_id TEXT PRIMARY KEY,
    environment_id TEXT NOT NULL,
    origin_run_id TEXT NOT NULL,
    manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json) AND json_type(manifest_json)='object'),
    manifest_digest TEXT NOT NULL CHECK (length(manifest_digest)=64),
    created_at TEXT NOT NULL,
    UNIQUE (environment_id, origin_run_id)
  ) STRICT`;
  yield* sql`CREATE TRIGGER file_task_review_immutable
    BEFORE UPDATE ON exodus_file_task_reviews
    BEGIN
      SELECT RAISE(ABORT, 'File task review manifest is immutable');
    END`;
  yield* sql`ALTER TABLE exodus_draft_proposals ADD COLUMN task_review_id TEXT
    REFERENCES exodus_file_task_reviews(review_id) ON DELETE RESTRICT`;
  yield* sql`CREATE INDEX file_task_review_drafts
    ON exodus_draft_proposals(environment_id, task_review_id) WHERE task_review_id IS NOT NULL`;
  yield* sql`CREATE TRIGGER file_task_review_draft_identity_immutable
    BEFORE UPDATE OF task_review_id, proposal_id, environment_id, resource_kind, project_id,
      relative_path, cwd, document_id, base_digest, patch, content, author_kind, author_bot_id,
      author_label, created_at ON exodus_draft_proposals
    WHEN OLD.task_review_id IS NOT NULL
      OR NEW.task_review_id IS NOT OLD.task_review_id
    BEGIN
      SELECT RAISE(ABORT, 'File task review draft identity and content are immutable');
    END`;
  // One explicit human decision per manifest. Factual progress is not a grant.
  yield* sql`CREATE TABLE exodus_file_task_review_decisions (
    review_id TEXT PRIMARY KEY REFERENCES exodus_file_task_reviews(review_id) ON DELETE RESTRICT,
    request_id TEXT NOT NULL UNIQUE,
    manifest_digest TEXT NOT NULL CHECK (length(manifest_digest)=64 AND manifest_digest NOT GLOB '*[^0-9a-f]*'),
    decision TEXT NOT NULL CHECK (decision IN ('apply','reject')),
    human_session_id TEXT NOT NULL,
    human_subject TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('processing','settled')),
    progress_version INTEGER NOT NULL CHECK (progress_version >= 1),
    outcomes_json TEXT NOT NULL CHECK (json_valid(outcomes_json) AND json_type(outcomes_json)='array'
      AND json_array_length(outcomes_json) BETWEEN 1 AND 8),
    stop_reason TEXT CHECK (stop_reason IN ('preflight_stale','preflight_denied','busy','scope_changed',
      'write_conflict','write_failed','interrupted','cancelled','unknown')),
    updated_at TEXT NOT NULL,
    CHECK (decision <> 'reject' OR (state='settled' AND stop_reason IS NULL)),
    CHECK (state <> 'processing' OR stop_reason IS NULL)
  ) STRICT`;
  yield* sql`CREATE TRIGGER file_task_review_decision_matches_manifest
    BEFORE INSERT ON exodus_file_task_review_decisions
    WHEN NOT EXISTS (SELECT 1 FROM exodus_file_task_reviews
      WHERE review_id=NEW.review_id AND manifest_digest=NEW.manifest_digest)
    BEGIN
      SELECT RAISE(ABORT, 'File task review decision does not match the frozen manifest');
    END`;
  yield* sql`CREATE TRIGGER file_task_review_decision_immutable
    BEFORE UPDATE OF review_id, request_id, manifest_digest, decision, human_session_id,
      human_subject, decided_at ON exodus_file_task_review_decisions
    BEGIN
      SELECT RAISE(ABORT, 'File task review decision identity is immutable');
    END`;
  yield* sql`CREATE TRIGGER file_task_review_decision_progress
    BEFORE UPDATE ON exodus_file_task_review_decisions
    WHEN OLD.state='settled' OR NEW.progress_version <> OLD.progress_version + 1
    BEGIN
      SELECT RAISE(ABORT, 'File task review decision progress cannot be reopened or skipped');
    END`;
});
