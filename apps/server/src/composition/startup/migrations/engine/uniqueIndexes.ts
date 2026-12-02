import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Unique indexes 001/002 create on first run; EngineBaseline history never replays those files. */
export const createOrchestrationUniqueIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_orch_events_stream_version ON orchestration_events(aggregate_kind, stream_id, stream_version)`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS orchestration_v2_projection_runs_thread_ordinal_idx ON orchestration_v2_projection_runs(thread_id, ordinal)`;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS orchestration_v2_projection_run_attempts_run_ordinal_idx ON orchestration_v2_projection_run_attempts(run_id, attempt_ordinal)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS orchestration_v2_projection_provider_turns_thread_ordinal_idx ON orchestration_v2_projection_provider_turns(provider_thread_id, ordinal)
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS orchestration_v2_projection_checkpoints_scope_ordinal_idx ON orchestration_v2_projection_checkpoints(scope_id, ordinal_within_scope)
  `;
});

export const createWorkflowRunsUniqueIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS workflow_runs_key ON workflow_runs (workflow, idempotency_key)`;
});

export const createWebhookPendingUniqueIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_pending_key ON scheduled_task_webhook_pending(task_id, coalesce_key) WHERE state = 'pending'`;
});

const engineUniqueIndexTables = [
  { name: "idx_orch_events_stream_version", table: "orchestration_events" },
  {
    name: "orchestration_v2_projection_runs_thread_ordinal_idx",
    table: "orchestration_v2_projection_runs",
  },
  {
    name: "orchestration_v2_projection_run_attempts_run_ordinal_idx",
    table: "orchestration_v2_projection_run_attempts",
  },
  {
    name: "orchestration_v2_projection_provider_turns_thread_ordinal_idx",
    table: "orchestration_v2_projection_provider_turns",
  },
  {
    name: "orchestration_v2_projection_checkpoints_scope_ordinal_idx",
    table: "orchestration_v2_projection_checkpoints",
  },
  { name: "workflow_runs_key", table: "workflow_runs" },
  { name: "idx_webhook_pending_key", table: "scheduled_task_webhook_pending" },
] as const;

export const readMissingEngineUniqueIndexes = Effect.fn("readMissingEngineUniqueIndexes")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    const present = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master WHERE type IN ('table', 'index')
    `;
    const have = new Set(present.map(({ name }) => name));
    return engineUniqueIndexTables.filter(({ name, table }) => have.has(table) && !have.has(name));
  },
);

export const hasMissingEngineUniqueIndexes = readMissingEngineUniqueIndexes().pipe(
  Effect.map((indexes) => indexes.length > 0),
);

export const ensureEngineUniqueIndexes = Effect.fn("ensureEngineUniqueIndexes")(function* () {
  const missing = yield* readMissingEngineUniqueIndexes();
  if (missing.length === 0) return;
  const names = new Set(missing.map(({ name }) => name));
  if (
    names.has("idx_orch_events_stream_version") ||
    names.has("orchestration_v2_projection_runs_thread_ordinal_idx") ||
    names.has("orchestration_v2_projection_run_attempts_run_ordinal_idx") ||
    names.has("orchestration_v2_projection_provider_turns_thread_ordinal_idx") ||
    names.has("orchestration_v2_projection_checkpoints_scope_ordinal_idx")
  ) {
    yield* createOrchestrationUniqueIndexes;
  }
  if (names.has("workflow_runs_key")) yield* createWorkflowRunsUniqueIndex;
  if (names.has("idx_webhook_pending_key")) yield* createWebhookPendingUniqueIndex;
});
