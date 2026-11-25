import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE exodus_bot_deletion_jobs (
      job_id TEXT PRIMARY KEY CHECK (length(trim(job_id)) > 0),
      bot_id TEXT NOT NULL UNIQUE REFERENCES exodus_bots(bot_id),
      barrier_at TEXT NOT NULL CHECK (length(trim(barrier_at)) > 0),
      status TEXT NOT NULL CHECK (
        status IN ('barrier_active', 'cleaning', 'completed', 'failed_retryable')
      ),
      last_error TEXT,
      started_at TEXT NOT NULL CHECK (length(trim(started_at)) > 0),
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      completed_at TEXT CHECK (completed_at IS NULL OR length(trim(completed_at)) > 0),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
      CHECK ((completed_at IS NOT NULL) = (status = 'completed'))
    ) STRICT
  `;

  yield* sql`
    CREATE INDEX idx_exodus_bot_deletion_jobs_status
    ON exodus_bot_deletion_jobs (status, started_at, job_id)
  `;

  yield* sql`
    CREATE TABLE exodus_bot_deletion_steps (
      job_id TEXT NOT NULL REFERENCES exodus_bot_deletion_jobs(job_id),
      step_kind TEXT NOT NULL CHECK (
        step_kind IN (
          'stop_active_runs',
          'cleanup_observation_rules',
          'cleanup_rich_content',
          'cleanup_persona',
          'cleanup_private_sessions',
          'cleanup_attachments_and_avatar',
          'cleanup_execution_snapshots',
          'finalize_tombstone'
        )
      ),
      status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      detail_json TEXT CHECK (detail_json IS NULL OR json_valid(detail_json)),
      last_error TEXT,
      updated_at TEXT NOT NULL CHECK (length(trim(updated_at)) > 0),
      completed_at TEXT CHECK (completed_at IS NULL OR length(trim(completed_at)) > 0),
      PRIMARY KEY (job_id, step_kind),
      CHECK ((completed_at IS NOT NULL) = (status = 'completed'))
    ) STRICT
  `;
});
