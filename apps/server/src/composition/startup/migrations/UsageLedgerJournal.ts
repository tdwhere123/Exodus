import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Invalidation is part of the fact transaction, including writes outside the
// event sink. A crash before reconciliation leaves a durable repair obligation.
const enqueue = (runIds: string) => `
  INSERT INTO exodus_usage_ledger_dirty (run_id, bot_id, occurred_at)
  SELECT run.run_id, COALESCE(binding.bot_id, ledger.bot_id), strftime('%Y-%m-%dT%H:%M:%fZ', run.requested_at)
  FROM exodus_runs AS run
  LEFT JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
  LEFT JOIN exodus_usage_cost_ledger AS ledger ON ledger.run_id = run.run_id
  WHERE COALESCE(binding.bot_id, ledger.bot_id) IS NOT NULL AND run.run_id IN (${runIds})
  UNION ALL
  SELECT ledger.run_id, ledger.bot_id, ledger.occurred_at FROM exodus_usage_cost_ledger AS ledger
  WHERE ledger.run_id IN (${runIds}) AND NOT EXISTS (SELECT 1 FROM exodus_runs WHERE run_id = ledger.run_id)
  ON CONFLICT(run_id) DO UPDATE SET
    bot_id = excluded.bot_id, occurred_at = excluded.occurred_at;
`;

const sources = [
  ["exodus_runs", (ref: string) => `SELECT ${ref}.run_id`],
  ["exodus_run_attempts", (ref: string) => `SELECT ${ref}.run_id`],
  ["exodus_execution_nodes", (ref: string) => `SELECT ${ref}.run_id`],
  ["exodus_work_attempts", (ref: string) => `SELECT ${ref}.run_id`],
  [
    "exodus_runtime_turns",
    (
      ref: string,
    ) => `SELECT run_id FROM exodus_run_attempts WHERE attempt_id = ${ref}.run_attempt_id
      UNION SELECT run_id FROM exodus_execution_nodes WHERE node_id = ${ref}.node_id`,
  ],
  [
    "exodus_execution_bindings",
    (ref: string) => `SELECT run_id FROM exodus_runs WHERE thread_id = ${ref}.thread_id`,
  ],
] as const;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE exodus_usage_cost_ledger ADD COLUMN facts_pruned INTEGER NOT NULL DEFAULT 0`;
  yield* sql`CREATE TABLE exodus_usage_ledger_dirty (
    run_id TEXT PRIMARY KEY NOT NULL,
    bot_id TEXT NOT NULL,
    occurred_at TEXT
  ) STRICT`;
  yield* sql`CREATE INDEX exodus_usage_ledger_dirty_bot_time
    ON exodus_usage_ledger_dirty(bot_id, occurred_at)`;
  yield* sql`CREATE INDEX exodus_usage_ledger_dirty_time
    ON exodus_usage_ledger_dirty(occurred_at)`;
  yield* sql`CREATE INDEX exodus_usage_cost_ledger_time
    ON exodus_usage_cost_ledger(occurred_at)`;
  yield* sql`CREATE INDEX exodus_runtime_turns_node_usage
    ON exodus_runtime_turns(node_id)`;
  yield* sql`CREATE INDEX exodus_execution_nodes_run_usage
    ON exodus_execution_nodes(run_id)`;
  for (const [table, runIds] of sources) {
    for (const operation of ["INSERT", "UPDATE"] as const) {
      const ids =
        operation === "INSERT" ? runIds("NEW") : `${runIds("OLD")} UNION ${runIds("NEW")}`;
      yield* sql.unsafe(`CREATE TRIGGER ${table}_usage_${operation.toLowerCase()}
        AFTER ${operation} ON ${table} BEGIN ${enqueue(ids)} END`);
    }
    if (table === "exodus_work_attempts") {
      yield* sql.unsafe(`CREATE TRIGGER ${table}_usage_delete AFTER DELETE ON ${table}
        BEGIN ${enqueue(runIds("OLD"))} END`);
      continue;
    }
    // Capture attribution before a source or binding disappears. Settled totals
    // survive pruning; an outstanding repair can only become unknown, never zero.
    // Later facts cannot be summed against an incomplete retained transcript.
    yield* sql.unsafe(`CREATE TRIGGER ${table}_usage_delete BEFORE DELETE ON ${table} BEGIN
      INSERT INTO exodus_usage_cost_ledger (
        run_id, attempt_id, bot_id, provider_instance_id, occurred_at,
        input_tokens, output_tokens, cost_units, cost_state, token_state, facts_pruned
      ) SELECT run.run_id, COALESCE(work.attempt_id, ''), binding.bot_id,
          COALESCE(run.provider_instance_id, 'unknown'),
          COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', run.requested_at), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          NULL, NULL, NULL, 'unknown', 'unknown', 1
        FROM exodus_runs AS run
        JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
        LEFT JOIN exodus_work_attempts AS work ON work.run_id = run.run_id
        WHERE binding.bot_id IS NOT NULL AND run.run_id IN (${runIds("OLD")})
        ON CONFLICT(run_id) DO UPDATE SET facts_pruned = 1,
          input_tokens = CASE WHEN EXISTS (SELECT 1 FROM exodus_usage_ledger_dirty WHERE run_id = excluded.run_id) THEN NULL ELSE input_tokens END,
          output_tokens = CASE WHEN EXISTS (SELECT 1 FROM exodus_usage_ledger_dirty WHERE run_id = excluded.run_id) THEN NULL ELSE output_tokens END,
          cost_units = CASE WHEN EXISTS (SELECT 1 FROM exodus_usage_ledger_dirty WHERE run_id = excluded.run_id) THEN NULL ELSE cost_units END,
          cost_state = CASE WHEN EXISTS (SELECT 1 FROM exodus_usage_ledger_dirty WHERE run_id = excluded.run_id) THEN 'unknown' ELSE cost_state END,
          token_state = CASE WHEN EXISTS (SELECT 1 FROM exodus_usage_ledger_dirty WHERE run_id = excluded.run_id) THEN 'unknown' ELSE token_state END;
      DELETE FROM exodus_usage_ledger_dirty WHERE run_id IN (${runIds("OLD")});
    END`);
  }
  // One upgrade pass schedules existing facts; normal reads never scan history.
  yield* sql.unsafe(enqueue("SELECT run_id FROM exodus_runs"));
});
