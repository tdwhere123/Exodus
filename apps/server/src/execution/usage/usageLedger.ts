import { TurnTokenUsage } from "@exodus/contracts/execution";
import { deriveRunUsageFromTurns } from "@exodus/shared/exodusUsageAttribution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlError, UnknownError } from "effect/sql/SqlError";
import { ObservationExecutionDueHint } from "../../platform/clock/SchedulerDueHints.ts";

const decodeTurnUsage = Schema.decodeUnknownOption(TurnTokenUsage);

export interface UsageLedgerRow {
  readonly runId: string;
  readonly attemptId: string;
  readonly botId: string;
  readonly providerInstanceId: string;
  readonly occurredAt: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly costUnits: number | null;
  readonly costState: "known" | "unknown";
  readonly tokenState: "known" | "partial" | "unknown";
}

const parseJson = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
};

const finiteCost = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const costFromPayload = (payload: unknown): number | undefined => {
  const parsed = parseJson(payload);
  if (parsed === null || typeof parsed !== "object") return undefined;
  const record = parsed as {
    readonly costUsd?: unknown;
    readonly cost?: { readonly amount?: unknown } | null;
  };
  return (
    finiteCost(record.costUsd) ??
    (record.cost === null || typeof record.cost !== "object"
      ? undefined
      : finiteCost(record.cost.amount))
  );
};

const tokensFromPayloads = (payloads: ReadonlyArray<unknown>) => {
  const turns = payloads.map((payload) => {
    const parsed = parseJson(payload);
    if (parsed === null || typeof parsed !== "object") return undefined;
    return Option.getOrUndefined(
      decodeTurnUsage((parsed as { readonly turnTokenUsage?: unknown }).turnTokenUsage),
    );
  });
  const derived = deriveRunUsageFromTurns(turns);
  if (derived.tokens === null || derived.usageStatus === "unavailable") {
    return { inputTokens: null, outputTokens: null, tokenState: "unknown" as const };
  }
  return {
    inputTokens: derived.tokens.inputTokens,
    outputTokens: derived.tokens.outputTokens,
    tokenState: derived.usageStatus === "complete" ? ("known" as const) : ("partial" as const),
  };
};

const costFromPayloads = (payloads: ReadonlyArray<unknown>) => {
  if (payloads.length === 0) return { costUnits: null, costState: "unknown" as const };
  let total = 0;
  for (const payload of payloads) {
    const cost = costFromPayload(payload);
    if (cost === undefined) return { costUnits: null, costState: "unknown" as const };
    total += cost;
  }
  return Number.isFinite(total)
    ? { costUnits: total, costState: "known" as const }
    : { costUnits: null, costState: "unknown" as const };
};

const upsertLedger = Effect.fn("UsageBudget.upsert")(function* (row: UsageLedgerRow) {
  const sql = yield* SqlClient.SqlClient;
  const changed = yield* sql`
    INSERT INTO exodus_usage_cost_ledger (
      run_id, attempt_id, bot_id, provider_instance_id, occurred_at,
      input_tokens, output_tokens, cost_units, cost_state, token_state
    ) VALUES (
      ${row.runId}, ${row.attemptId}, ${row.botId}, ${row.providerInstanceId}, ${row.occurredAt},
      ${row.inputTokens}, ${row.outputTokens}, ${row.costUnits}, ${row.costState}, ${row.tokenState}
    )
    ON CONFLICT(run_id) DO UPDATE SET
      attempt_id = excluded.attempt_id,
      bot_id = excluded.bot_id,
      provider_instance_id = excluded.provider_instance_id,
      occurred_at = excluded.occurred_at,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      cost_units = excluded.cost_units,
      cost_state = excluded.cost_state,
      token_state = excluded.token_state
    WHERE attempt_id IS NOT excluded.attempt_id OR bot_id IS NOT excluded.bot_id
      OR provider_instance_id IS NOT excluded.provider_instance_id
      OR occurred_at IS NOT excluded.occurred_at
      OR input_tokens IS NOT excluded.input_tokens OR output_tokens IS NOT excluded.output_tokens
      OR cost_units IS NOT excluded.cost_units OR cost_state IS NOT excluded.cost_state
      OR token_state IS NOT excluded.token_state
    RETURNING run_id
  `;
  // A budget check that merely synchronizes identical usage must not wake itself.
  if (changed.length > 0 && (row.costState === "known" || row.tokenState === "known")) {
    const hint = yield* ObservationExecutionDueHint;
    if (hint !== undefined) yield* sql.afterCommit(hint.invalidate);
  }
});

export const recordUsageCostInTx = upsertLedger;

interface UsageLedgerScope {
  readonly botId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly runId?: string;
}

const readDirtyRuns = Effect.fn("UsageBudget.readDirtyRuns")(function* (
  sql: SqlClient.SqlClient,
  scope: UsageLedgerScope,
) {
  // Separate NULL timestamps from the range so SQLite can seek the full
  // (bot_id, occurred_at) index instead of filtering all of a Bot's history.
  // Batches keep the following IN parameters below SQLite's statement limit.
  const pending = yield* sql<{ readonly runId: string }>`
        SELECT run_id AS runId FROM exodus_usage_ledger_dirty
        WHERE occurred_at IS NOT NULL
          ${scope.botId === undefined ? sql`` : sql`AND bot_id = ${scope.botId}`}
          ${scope.from === undefined ? sql`` : sql`AND occurred_at >= ${scope.from}`}
          ${scope.to === undefined ? sql`` : sql`AND occurred_at <= ${scope.to}`}
          ${scope.runId === undefined ? sql`` : sql`AND run_id = ${scope.runId}`}
        UNION ALL
        SELECT run_id AS runId FROM exodus_usage_ledger_dirty
        WHERE occurred_at IS NULL
          ${scope.botId === undefined ? sql`` : sql`AND bot_id = ${scope.botId}`}
          ${scope.runId === undefined ? sql`` : sql`AND run_id = ${scope.runId}`}
        LIMIT 256
      `;
  if (!pending.length) return [];
  return yield* sql<{
    readonly botId: string | null;
    readonly runId: string;
    readonly sourceRunId: string | null;
    readonly attemptId: string | null;
    readonly providerInstanceId: string | null;
    readonly requestedAt: string | null;
    readonly cancelledBeforeStart: number | null;
    readonly factsPruned: number | null;
  }>`
    SELECT COALESCE(binding.bot_id, ledger.bot_id) AS botId, dirty.run_id AS runId, run.run_id AS sourceRunId,
           work.attempt_id AS attemptId, ledger.facts_pruned AS factsPruned,
           run.provider_instance_id AS providerInstanceId, run.requested_at AS requestedAt,
           (run.status = 'cancelled' AND json_type(run.payload_json, '$.startedAt') = 'null'
             AND json_extract(run.payload_json, '$.queueRevision') > 0) AS cancelledBeforeStart
    FROM exodus_usage_ledger_dirty AS dirty
    LEFT JOIN exodus_runs AS run ON run.run_id = dirty.run_id
    LEFT JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
    LEFT JOIN exodus_work_attempts AS work ON work.run_id = run.run_id
    LEFT JOIN exodus_usage_cost_ledger AS ledger ON ledger.run_id = dirty.run_id
        WHERE dirty.run_id IN ${sql.in(pending.map((row) => row.runId))}
  `;
});

export const syncUsageLedgerInTx = Effect.fn("UsageBudget.sync")(function* (
  scope: UsageLedgerScope = {},
) {
  const sql = yield* SqlClient.SqlClient;
  // Nested callers retain the fact transaction. Standalone reads also commit
  // the rebuilt rows and acknowledgement together, or leave both untouched.
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      while (true) {
        const runs = yield* readDirtyRuns(sql, scope);
        if (!runs.length) return;
        const payloads = new Map<string, unknown[]>();
        if (runs.length > 0) {
          const runIds = [...new Set(runs.map((run) => run.runId))];
          const turnRows = yield* sql<{
            readonly runId: string;
            readonly turnId: string;
            readonly payloadJson: unknown;
          }>`
      SELECT attempt.run_id AS runId, turn.provider_turn_id AS turnId, turn.payload_json AS payloadJson
      FROM exodus_runtime_turns AS turn
      JOIN exodus_run_attempts AS attempt ON attempt.attempt_id = turn.run_attempt_id
      WHERE attempt.run_id IN ${sql.in(runIds)}
      UNION
      SELECT node.run_id AS runId, turn.provider_turn_id AS turnId, turn.payload_json AS payloadJson
      FROM exodus_runtime_turns AS turn
      JOIN exodus_execution_nodes AS node ON node.node_id = turn.node_id
      WHERE node.run_id IS NOT NULL AND node.run_id IN ${sql.in(runIds)}
    `;
          const seen = new Set<string>();
          for (const turn of turnRows) {
            const key = `${turn.runId}\0${turn.turnId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const list = payloads.get(turn.runId);
            if (list === undefined) payloads.set(turn.runId, [turn.payloadJson]);
            else list.push(turn.payloadJson);
          }
        }
        const written = new Set<string>();
        for (const run of runs) {
          if (written.has(run.runId)) continue;
          written.add(run.runId);
          // Cleanup may remove source rows after accounting. Keep the historical
          // ledger; source deletion is not evidence of a refund or zero usage.
          if (run.sourceRunId === null) {
            // A new provider fact after pruning invalidates the retained total.
            // The original attribution remains in the ledger even without a Run.
            yield* sql`UPDATE exodus_usage_cost_ledger SET
              input_tokens = NULL, output_tokens = NULL, cost_units = NULL,
              cost_state = 'unknown', token_state = 'unknown'
              WHERE run_id = ${run.runId}`;
            yield* sql`DELETE FROM exodus_usage_ledger_dirty WHERE run_id = ${run.runId}`;
            continue;
          }
          if (run.botId === null || run.providerInstanceId === null) {
            return yield* new SqlError({
              reason: new UnknownError({
                cause: undefined,
                operation: "reconcileUsage",
                message: "Usage attribution could not be confirmed",
              }),
            });
          }
          const parsedAt =
            run.requestedAt === null ? Option.none() : DateTime.make(run.requestedAt);
          const stamped = Option.isSome(parsedAt);
          const occurredAt = stamped
            ? DateTime.formatIso(parsedAt.value)
            : DateTime.formatIso(yield* DateTime.now);
          const runPayloads = payloads.get(run.runId) ?? [];
          // A cancelled queue entry with no start or provider turn consumed no budget.
          // Failed, interrupted or unreported requests are never proof of zero usage.
          const unstarted =
            run.factsPruned !== 1 && run.cancelledBeforeStart === 1 && runPayloads.length === 0;
          const tokens = unstarted
            ? { inputTokens: 0, outputTokens: 0, tokenState: "known" as const }
            : run.factsPruned === 1 || !stamped
              ? { inputTokens: null, outputTokens: null, tokenState: "unknown" as const }
              : tokensFromPayloads(runPayloads);
          const cost = unstarted
            ? { costUnits: 0, costState: "known" as const }
            : stamped && run.factsPruned !== 1
              ? costFromPayloads(runPayloads)
              : { costUnits: null, costState: "unknown" as const };
          yield* upsertLedger({
            runId: run.runId,
            attemptId: run.attemptId ?? "",
            botId: run.botId,
            providerInstanceId: run.providerInstanceId,
            occurredAt,
            inputTokens: tokens.tokenState === "unknown" ? null : tokens.inputTokens,
            outputTokens: tokens.tokenState === "unknown" ? null : tokens.outputTokens,
            costUnits: cost.costUnits,
            costState: cost.costState,
            tokenState: tokens.tokenState,
          });
          yield* sql`DELETE FROM exodus_usage_ledger_dirty WHERE run_id = ${run.runId}`;
        }
      }
    }),
  );
});
