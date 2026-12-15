import {
  TurnTokenUsage,
  UsageCompleteness,
  type UsageExportRequest,
  type UsagePeriodBudgetSettings,
} from "@exodus/contracts/execution";
import { deriveRunUsageFromTurns } from "@exodus/shared/exodusUsageAttribution";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { hasRoomReservationInTx } from "./roomReservations.ts";

const decodeTurnUsage = Schema.decodeUnknownOption(TurnTokenUsage);

export interface CostCeilingDecision {
  readonly kind: "allow" | "unknown" | "exceeded";
}

/** Unknown observations block before any numeric compare, so a missing cost is never treated as zero. */
export function decideCostCeiling(input: {
  readonly ceiling: number;
  readonly knownCostUnits: number;
  readonly unknownCostCount: number;
}): CostCeilingDecision {
  if (input.unknownCostCount > 0) return { kind: "unknown" };
  if (!Number.isFinite(input.knownCostUnits) || input.knownCostUnits < 0)
    return { kind: "unknown" };
  if (!Number.isFinite(input.ceiling) || input.ceiling < 0) return { kind: "unknown" };
  if (input.knownCostUnits >= input.ceiling) return { kind: "exceeded" };
  return { kind: "allow" };
}

function decideTokenCeiling(input: {
  readonly ceiling: number;
  readonly knownTokens: number;
  readonly unknownTokenCount: number;
}): CostCeilingDecision {
  return decideCostCeiling({
    ceiling: input.ceiling,
    knownCostUnits: input.knownTokens,
    unknownCostCount: input.unknownTokenCount,
  });
}

export interface UsagePeriodCheck {
  readonly period: "day" | "week" | "month";
  readonly scope: "global" | "bot";
  readonly maxCostUnits: number | null;
  readonly maxTokens: number | null;
  readonly enforcement: "hard" | "soft";
}

export interface UsageBudgetBlock {
  readonly kind: "unknown" | "exceeded";
  readonly reason: string;
}

export interface UsageBudgetAlert {
  readonly period: UsagePeriodCheck["period"];
  readonly scope: UsagePeriodCheck["scope"];
  readonly limit: "cost" | "tokens";
  readonly kind: "unknown" | "exceeded";
}

interface LedgerWrite {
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

interface LedgerRead extends LedgerWrite {}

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

/** Period boundaries are UTC so they compare directly with stored ISO timestamps. */
function periodStartIso(nowMs: number, period: UsagePeriodCheck["period"]): string {
  const parts = DateTime.toParts(DateTime.makeUnsafe(nowMs));
  if (period === "month") {
    return DateTime.formatIso(
      DateTime.makeUnsafe({ year: parts.year, month: parts.month, day: 1 }),
    );
  }
  if (period === "week") {
    const offset = parts.weekDay === 0 ? 6 : parts.weekDay - 1;
    const monday = DateTime.toParts(DateTime.makeUnsafe(nowMs - offset * 86_400_000));
    return DateTime.formatIso(
      DateTime.makeUnsafe({ year: monday.year, month: monday.month, day: monday.day }),
    );
  }
  return DateTime.formatIso(
    DateTime.makeUnsafe({ year: parts.year, month: parts.month, day: parts.day }),
  );
}

const tableExists = Effect.fn("UsageBudget.tableExists")(function* (name: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${name}
  `;
  return rows.length > 0;
});

const upsertLedger = Effect.fn("UsageBudget.upsert")(function* (row: LedgerWrite) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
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
  `;
});

export const recordUsageCostInTx = upsertLedger;

type PeriodResolution =
  | { readonly _tag: "confirmed"; readonly periods: ReadonlyArray<UsagePeriodCheck> }
  | { readonly _tag: "unconfirmable" };

const configuredPeriods = Effect.fn("UsageBudget.configuredPeriods")(function* (
  botId: string,
): Effect.fn.Return<PeriodResolution> {
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  // A missing service is not the same as a saved budget of none.
  if (settings === undefined) return { _tag: "unconfirmable" };
  const read = yield* Effect.exit(settings.getSettings);
  if (Exit.isFailure(read)) return { _tag: "unconfirmable" };
  return {
    _tag: "confirmed",
    periods: periodsFromSettings(read.value.usagePeriodBudgets, botId),
  };
});

function periodsFromSettings(
  budgets: UsagePeriodBudgetSettings,
  botId: string,
): ReadonlyArray<UsagePeriodCheck> {
  const checks: UsagePeriodCheck[] = [];
  const push = (
    scope: UsagePeriodCheck["scope"],
    set: UsagePeriodBudgetSettings["global"] | null,
  ) => {
    if (set === null) return;
    for (const period of ["day", "week", "month"] as const) {
      const window = set[period];
      if (window === null) continue;
      if (window.maxCostUnits === null && window.maxTokens === null) continue;
      checks.push({
        period,
        scope,
        maxCostUnits: window.maxCostUnits,
        maxTokens: window.maxTokens,
        enforcement: window.enforcement,
      });
    }
  };
  push("global", budgets.global);
  const botSet = Object.entries(budgets.byBot).find(([id]) => id === botId)?.[1] ?? null;
  push("bot", botSet);
  return checks;
}

interface WindowTotals {
  readonly knownCost: number;
  readonly unknownCost: number;
  readonly knownTokens: number;
  readonly unknownTokens: number;
}

const sumWindow = Effect.fn("UsageBudget.sumWindow")(function* (
  botId: string,
  start: string,
  scope: UsagePeriodCheck["scope"],
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<WindowTotals>`
    SELECT
      COALESCE(SUM(CASE WHEN cost_state = 'known' THEN cost_units ELSE 0 END), 0) AS knownCost,
      COALESCE(SUM(CASE WHEN cost_state = 'unknown' THEN 1 ELSE 0 END), 0) AS unknownCost,
      COALESCE(SUM(CASE WHEN token_state = 'known' THEN input_tokens + output_tokens ELSE 0 END), 0) AS knownTokens,
      COALESCE(SUM(CASE WHEN token_state <> 'known' THEN 1 ELSE 0 END), 0) AS unknownTokens
    FROM exodus_usage_cost_ledger
    WHERE occurred_at >= ${start}
      ${scope === "bot" ? sql`AND bot_id = ${botId}` : sql``}
  `;
  return row ?? { knownCost: 0, unknownCost: 0, knownTokens: 0, unknownTokens: 0 };
});

const evaluateWindow = (
  check: Pick<UsagePeriodCheck, "maxCostUnits" | "maxTokens">,
  totals: WindowTotals,
): ReadonlyArray<{ readonly limit: "cost" | "tokens"; readonly kind: "unknown" | "exceeded" }> => {
  const alerts: Array<{ limit: "cost" | "tokens"; kind: "unknown" | "exceeded" }> = [];
  if (check.maxCostUnits !== null) {
    const decision = decideCostCeiling({
      ceiling: check.maxCostUnits,
      knownCostUnits: totals.knownCost,
      unknownCostCount: totals.unknownCost,
    });
    if (decision.kind !== "allow") alerts.push({ limit: "cost", kind: decision.kind });
  }
  if (check.maxTokens !== null) {
    const decision = decideTokenCeiling({
      ceiling: check.maxTokens,
      knownTokens: totals.knownTokens,
      unknownTokenCount: totals.unknownTokens,
    });
    if (decision.kind !== "allow") alerts.push({ limit: "tokens", kind: decision.kind });
  }
  return alerts;
};

export const syncUsageLedgerInTx = Effect.fn("UsageBudget.sync")(function* () {
  if (!(yield* tableExists("orchestration_v2_projection_runs"))) return;
  if (!(yield* tableExists("exodus_execution_bindings"))) return;
  if (!(yield* tableExists("exodus_usage_cost_ledger"))) return;
  const sql = yield* SqlClient.SqlClient;
  const runs = yield* sql<{
    readonly botId: string;
    readonly runId: string;
    readonly attemptId: string | null;
    readonly providerInstanceId: string;
    readonly requestedAt: string | null;
    readonly cancelledBeforeStart: number | null;
  }>`
    SELECT binding.bot_id AS botId, run.run_id AS runId, work.attempt_id AS attemptId,
           run.provider_instance_id AS providerInstanceId, run.requested_at AS requestedAt,
           (run.status = 'cancelled' AND json_type(run.payload_json, '$.startedAt') = 'null'
             AND json_extract(run.payload_json, '$.queueRevision') > 0) AS cancelledBeforeStart
    FROM orchestration_v2_projection_runs AS run
    JOIN exodus_execution_bindings AS binding ON binding.thread_id = run.thread_id
    LEFT JOIN exodus_work_attempts AS work ON work.run_id = run.run_id
    WHERE run.provider_instance_id IS NOT NULL AND binding.bot_id IS NOT NULL
  `;
  const turnsReady =
    (yield* tableExists("orchestration_v2_projection_provider_turns")) &&
    (yield* tableExists("orchestration_v2_projection_run_attempts")) &&
    (yield* tableExists("orchestration_v2_projection_nodes"));
  const payloads = new Map<string, unknown[]>();
  if (turnsReady && runs.length > 0) {
    const runIds = [...new Set(runs.map((run) => run.runId))];
    const turnRows = yield* sql<{
      readonly runId: string;
      readonly turnId: string;
      readonly payloadJson: unknown;
    }>`
      SELECT attempt.run_id AS runId, turn.provider_turn_id AS turnId, turn.payload_json AS payloadJson
      FROM orchestration_v2_projection_provider_turns AS turn
      JOIN orchestration_v2_projection_run_attempts AS attempt ON attempt.attempt_id = turn.run_attempt_id
      WHERE attempt.run_id IN ${sql.in(runIds)}
      UNION
      SELECT node.run_id AS runId, turn.provider_turn_id AS turnId, turn.payload_json AS payloadJson
      FROM orchestration_v2_projection_provider_turns AS turn
      JOIN orchestration_v2_projection_nodes AS node ON node.node_id = turn.node_id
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
    const parsedAt = run.requestedAt === null ? Option.none() : DateTime.make(run.requestedAt);
    const stamped = Option.isSome(parsedAt);
    const occurredAt = stamped
      ? DateTime.formatIso(parsedAt.value)
      : DateTime.formatIso(yield* DateTime.now);
    const runPayloads = payloads.get(run.runId) ?? [];
    // A cancelled queue entry with no start or provider turn consumed no budget.
    // Failed, interrupted or unreported requests are never proof of zero usage.
    const unstarted = turnsReady && run.cancelledBeforeStart === 1 && runPayloads.length === 0;
    const tokens = unstarted
      ? { inputTokens: 0, outputTokens: 0, tokenState: "known" as const }
      : tokensFromPayloads(runPayloads);
    const cost = unstarted
      ? { costUnits: 0, costState: "known" as const }
      : stamped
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
  }
});

const reasonFor = (kind: "unknown" | "exceeded", limit: "cost" | "tokens") =>
  kind === "unknown"
    ? limit === "cost"
      ? "Recorded usage has an unknown cost, so the limit cannot be confirmed"
      : "Recorded usage has an unknown token total, so the limit cannot be confirmed"
    : limit === "cost"
      ? "The configured cost limit is exhausted"
      : "The configured token limit is exhausted";

export const enforceUsageBudgetsInTx = Effect.fn("UsageBudget.enforce")(function* (input: {
  readonly reconciledRetry?: string | undefined;
  readonly botId: string;
  readonly maxCostUnitsPerWindow: number | null;
  readonly quotaWindowMs: number;
  readonly periods?: ReadonlyArray<UsagePeriodCheck>;
}) {
  const resolution =
    input.periods === undefined
      ? yield* configuredPeriods(input.botId)
      : { _tag: "confirmed" as const, periods: input.periods };
  // An unreadable budget must not look like "no limit" and let the task start.
  if (resolution._tag === "unconfirmable") {
    return {
      kind: "unknown",
      reason: "Usage budget settings could not be confirmed, so the task cannot start",
    } satisfies UsageBudgetBlock;
  }
  const periods = resolution.periods;
  const hard = periods.filter((period) => period.enforcement === "hard");
  if (input.maxCostUnitsPerWindow === null && hard.length === 0) return undefined;
  if (!(yield* tableExists("exodus_usage_cost_ledger"))) {
    return {
      kind: "unknown",
      reason: "The usage ledger is unavailable, so the cost limit cannot be confirmed",
    } satisfies UsageBudgetBlock;
  }
  const synced = yield* Effect.exit(syncUsageLedgerInTx());
  if (Exit.isFailure(synced)) {
    return {
      kind: "unknown",
      reason: "Usage could not be confirmed from recorded runs",
    } satisfies UsageBudgetBlock;
  }
  if (input.maxCostUnitsPerWindow !== null) {
    if (!Number.isFinite(input.quotaWindowMs) || input.quotaWindowMs < 0) {
      return {
        kind: "unknown",
        reason: "The configured cost window cannot be confirmed",
      } satisfies UsageBudgetBlock;
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const start = DateTime.formatIso(DateTime.makeUnsafe(nowMs - input.quotaWindowMs));
    const totals = yield* sumWindow(input.botId, start, "bot");
    const decision = decideCostCeiling({
      ceiling: input.maxCostUnitsPerWindow,
      knownCostUnits: totals.knownCost,
      unknownCostCount: totals.unknownCost,
    });
    if (decision.kind !== "allow") {
      return {
        kind: decision.kind,
        reason: reasonFor(decision.kind, "cost"),
      } satisfies UsageBudgetBlock;
    }
  }
  if (
    hard.length > 0 &&
    (yield* hasRoomReservationInTx({
      reconciledRetry: input.reconciledRetry,
      botId: input.botId,
      global: hard.some((period) => period.scope === "global"),
    }))
  ) {
    return {
      kind: "unknown",
      reason: "An outstanding Room delivery has not settled its usage",
    } satisfies UsageBudgetBlock;
  }
  const now = yield* Clock.currentTimeMillis;
  for (const period of hard) {
    const totals = yield* sumWindow(input.botId, periodStartIso(now, period.period), period.scope);
    const alerts = evaluateWindow(period, totals);
    const first = alerts[0];
    if (first !== undefined) {
      return {
        kind: first.kind,
        reason: reasonFor(first.kind, first.limit),
      } satisfies UsageBudgetBlock;
    }
  }
  return undefined;
});

/** Check immediately before inserting or retrying the delivery in the admission transaction. */
export const enforceRoomUsageBudgetInTx = Effect.fn("UsageBudget.admitRoom")(function* (input: {
  readonly reconciledRetry?: string | undefined;
  readonly botId: string;
}) {
  return yield* enforceUsageBudgetsInTx({
    reconciledRetry: input.reconciledRetry,
    botId: input.botId,
    maxCostUnitsPerWindow: null,
    quotaWindowMs: 0,
  });
});

export const readBudgetStatus = Effect.fn("UsageBudget.status")(function* (input: {
  readonly botId: string;
  readonly periods?: ReadonlyArray<UsagePeriodCheck>;
}) {
  const resolution =
    input.periods === undefined
      ? yield* configuredPeriods(input.botId)
      : { _tag: "confirmed" as const, periods: input.periods };
  const periods = resolution._tag === "confirmed" ? resolution.periods : [];
  if (periods.length === 0 || !(yield* tableExists("exodus_usage_cost_ledger"))) {
    return { alerts: [] as ReadonlyArray<UsageBudgetAlert> };
  }
  yield* Effect.exit(syncUsageLedgerInTx());
  const now = yield* Clock.currentTimeMillis;
  const alerts: UsageBudgetAlert[] = [];
  for (const period of periods) {
    const totals = yield* sumWindow(input.botId, periodStartIso(now, period.period), period.scope);
    for (const alert of evaluateWindow(period, totals)) {
      alerts.push({ period: period.period, scope: period.scope, ...alert });
    }
  }
  return { alerts };
});

const UsageExportDocument = Schema.Struct({
  completeness: UsageCompleteness,
  rows: Schema.Array(
    Schema.Struct({
      botId: Schema.String,
      runId: Schema.String,
      attemptId: Schema.String,
      occurredAt: Schema.String,
      inputTokens: Schema.NullOr(Schema.Number),
      outputTokens: Schema.NullOr(Schema.Number),
      costUnits: Schema.NullOr(Schema.Number),
      costState: Schema.Literals(["known", "unknown"]),
      tokenState: Schema.Literals(["known", "partial", "unknown"]),
    }),
  ),
});
const encodeExportDocument = Schema.encodeEffect(Schema.fromJsonString(UsageExportDocument));

const csvField = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

const completenessOf = (rows: ReadonlyArray<LedgerRead>): UsageCompleteness => {
  if (rows.length === 0) return "complete";
  const unknown = rows.filter(
    (row) => row.costState === "unknown" || row.tokenState !== "known",
  ).length;
  if (unknown === 0) return "complete";
  return unknown === rows.length ? "unknown" : "partial";
};

export const exportUsageLedger = Effect.fn("UsageBudget.export")(function* (
  input: UsageExportRequest,
) {
  const header =
    "botId,runId,attemptId,occurredAt,inputTokens,outputTokens,costUnits,costState,tokenState";
  if (!(yield* tableExists("exodus_usage_cost_ledger"))) {
    const body = input.format === "json" ? '{"completeness":"unknown","rows":[]}' : `${header}\n`;
    return { format: input.format, body, completeness: "unknown" as const };
  }
  yield* Effect.exit(syncUsageLedgerInTx());
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly botId: string;
    readonly runId: string;
    readonly attemptId: string;
    readonly occurredAt: string;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly costUnits: number | null;
    readonly costState: "known" | "unknown";
    readonly tokenState: "known" | "partial" | "unknown";
  }>`
    SELECT bot_id AS botId, run_id AS runId, attempt_id AS attemptId, occurred_at AS occurredAt,
           input_tokens AS inputTokens, output_tokens AS outputTokens, cost_units AS costUnits,
           cost_state AS costState, token_state AS tokenState
    FROM exodus_usage_cost_ledger
    WHERE 1 = 1
      ${input.botId === undefined ? sql`` : sql`AND bot_id = ${input.botId}`}
      ${input.from === undefined ? sql`` : sql`AND occurred_at >= ${input.from}`}
      ${input.to === undefined ? sql`` : sql`AND occurred_at <= ${input.to}`}
    ORDER BY occurred_at, run_id
  `;
  const ledger = rows.map((row) => ({
    ...row,
    providerInstanceId: "",
  })) satisfies ReadonlyArray<LedgerRead>;
  const completeness = completenessOf(ledger);
  if (input.format === "csv") {
    const lines = ledger.map((row) =>
      [
        row.botId,
        row.runId,
        row.attemptId,
        row.occurredAt,
        row.inputTokens === null ? "" : String(row.inputTokens),
        row.outputTokens === null ? "" : String(row.outputTokens),
        row.costUnits === null ? "" : String(row.costUnits),
        row.costState,
        row.tokenState,
      ]
        .map(csvField)
        .join(","),
    );
    return {
      format: input.format,
      body: `${header}\n${lines.join("\n")}${lines.length === 0 ? "" : "\n"}`,
      completeness,
    };
  }
  const body = yield* encodeExportDocument({ completeness, rows: ledger }).pipe(Effect.orDie);
  return { format: input.format, body, completeness };
});
