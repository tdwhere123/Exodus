import {
  UsageCompleteness,
  type UsageExportRequest,
  type UsagePeriodBudgetSettings,
} from "@exodus/contracts/execution";
import type { WorkAttemptId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlError, UnknownError } from "effect/sql/SqlError";

import * as ServerSettings from "../../host/settings/serverSettings.ts";
import { hasRoomReservationInTx } from "./roomReservations.ts";
import { hasRemoteWorkReservationInTx } from "./workReservations.ts";
import { syncUsageLedgerInTx, type UsageLedgerRow } from "./usageLedger.ts";
export { recordUsageCostInTx, syncUsageLedgerInTx } from "./usageLedger.ts";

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
  // Eligibility can only be reconsidered using a real budget boundary or settlement.
  readonly retry?:
    | { readonly kind: "window"; readonly atMs: number }
    | { readonly kind: "settlement"; readonly atMs?: number };
}

export interface UsageBudgetAlert {
  readonly period: UsagePeriodCheck["period"];
  readonly scope: UsagePeriodCheck["scope"];
  readonly limit: "cost" | "tokens";
  readonly kind: "unknown" | "exceeded";
}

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

const periodEndMs = (nowMs: number, period: UsagePeriodCheck["period"]) =>
  DateTime.toEpochMillis(
    DateTime.add(
      DateTime.makeUnsafe(periodStartIso(nowMs, period)),
      period === "month" ? { months: 1 } : { days: period === "week" ? 7 : 1 },
    ),
  );

const tableExists = Effect.fn("UsageBudget.tableExists")(function* (name: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${name}
  `;
  return rows.length > 0;
});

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
  readonly oldestRelevantCostAt: string | null;
  readonly knownTokens: number;
  readonly unknownTokens: number;
}

const sumWindow = Effect.fn("UsageBudget.sumWindow")(function* (
  botId: string,
  start: string,
  scope: UsagePeriodCheck["scope"],
  end: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<WindowTotals>`
    SELECT
      COALESCE(SUM(CASE WHEN cost_state = 'known' THEN cost_units ELSE 0 END), 0) AS knownCost,
      COALESCE(SUM(CASE WHEN cost_state = 'unknown' THEN 1 ELSE 0 END), 0) AS unknownCost,
      MIN(CASE WHEN cost_state = 'unknown' OR cost_units > 0 THEN occurred_at END) AS oldestRelevantCostAt,
      COALESCE(SUM(CASE WHEN token_state = 'known' THEN input_tokens + output_tokens ELSE 0 END), 0) AS knownTokens,
      COALESCE(SUM(CASE WHEN token_state <> 'known' THEN 1 ELSE 0 END), 0) AS unknownTokens
    FROM exodus_usage_cost_ledger
    WHERE occurred_at >= ${start} AND occurred_at <= ${end}
      ${scope === "bot" ? sql`AND bot_id = ${botId}` : sql``}
  `;
  return (
    row ?? {
      knownCost: 0,
      unknownCost: 0,
      oldestRelevantCostAt: null,
      knownTokens: 0,
      unknownTokens: 0,
    }
  );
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

const reasonFor = (kind: "unknown" | "exceeded", limit: "cost" | "tokens") =>
  kind === "unknown"
    ? limit === "cost"
      ? "Recorded usage has an unknown cost, so the limit cannot be confirmed"
      : "Recorded usage has an unknown token total, so the limit cannot be confirmed"
    : limit === "cost"
      ? "The configured cost limit is exhausted"
      : "The configured token limit is exhausted";

const rollingCostBlock = Effect.fn("UsageBudget.rollingCostBlock")(function* (
  botId: string,
  maxCostUnitsPerWindow: number | null,
  quotaWindowMs: number,
  nowMs: number,
  end: string,
) {
  if (maxCostUnitsPerWindow !== null) {
    const start = DateTime.formatIso(DateTime.makeUnsafe(nowMs - quotaWindowMs));
    const totals = yield* sumWindow(botId, start, "bot", end);
    const decision = decideCostCeiling({
      ceiling: maxCostUnitsPerWindow,
      knownCostUnits: totals.knownCost,
      unknownCostCount: totals.unknownCost,
    });
    if (decision.kind !== "allow") {
      const oldest =
        totals.oldestRelevantCostAt === null
          ? undefined
          : Option.getOrUndefined(DateTime.make(totals.oldestRelevantCostAt));
      // The query includes the lower bound, so the first relevant entry
      // leaves the rolling window one millisecond after its boundary.
      const atMs =
        oldest === undefined ? undefined : DateTime.toEpochMillis(oldest) + quotaWindowMs + 1;
      const block: UsageBudgetBlock = {
        kind: decision.kind,
        reason: reasonFor(decision.kind, "cost"),
        ...(maxCostUnitsPerWindow > 0 && atMs !== undefined && Number.isFinite(atMs) && atMs > nowMs
          ? { retry: { kind: decision.kind === "unknown" ? "settlement" : "window", atMs } }
          : {}),
      };
      return block;
    }
  }
  return undefined;
});

const checkOutstandingRoomReservation = Effect.fn("UsageBudget.outstandingRoomReservation")(
  function* (input: {
    readonly reconciledRetry?: string | undefined;
    readonly botId: string;
    readonly hard: ReadonlyArray<UsagePeriodCheck>;
  }) {
    if (
      input.hard.length > 0 &&
      (yield* hasRoomReservationInTx({
        reconciledRetry: input.reconciledRetry,
        botId: input.botId,
        global: input.hard.some((period) => period.scope === "global"),
      }))
    ) {
      const block: UsageBudgetBlock = {
        kind: "unknown",
        reason: "An outstanding Room delivery has not settled its usage",
        retry: { kind: "settlement" },
      };
      return block;
    }
    return undefined;
  },
);

const outstandingRemoteReservation = Effect.fn("UsageBudget.outstandingRemoteReservation")(
  function* (
    botId: string,
    hard: ReadonlyArray<UsagePeriodCheck>,
    excludeAttemptId: WorkAttemptId | undefined,
  ) {
    if (
      !(yield* hasRemoteWorkReservationInTx({
        botId,
        global: hard.some((period) => period.scope === "global"),
        excludeAttemptId,
      }))
    )
      return undefined;
    const block: UsageBudgetBlock = {
      kind: "unknown",
      reason: "An outstanding remote Worker has not settled its usage",
      retry: { kind: "settlement" },
    };
    return block;
  },
);

export const enforceUsageBudgetsInTx = Effect.fn("UsageBudget.enforce")(function* (input: {
  readonly reconciledRetry?: string | undefined;
  /** Internal reserve recheck of the exact, already verified remote attempt. */
  readonly verifiedRemoteReservationAttempt?: WorkAttemptId | undefined;
  readonly botId: string;
  readonly maxCostUnitsPerWindow: number | null;
  readonly quotaWindowMs: number;
  readonly periods?: ReadonlyArray<UsagePeriodCheck>;
}) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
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
      if (
        input.maxCostUnitsPerWindow !== null &&
        (!Number.isFinite(input.quotaWindowMs) || input.quotaWindowMs < 0)
      ) {
        return {
          kind: "unknown",
          reason: "The configured cost window cannot be confirmed",
        } satisfies UsageBudgetBlock;
      }
      const nowMs = yield* Clock.currentTimeMillis;
      const end = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
      const synced = yield* Effect.exit(
        Effect.gen(function* () {
          if (input.maxCostUnitsPerWindow !== null) {
            yield* syncUsageLedgerInTx({
              botId: input.botId,
              from: DateTime.formatIso(DateTime.makeUnsafe(nowMs - input.quotaWindowMs)),
              to: end,
            });
          }
          for (const period of hard) {
            yield* syncUsageLedgerInTx({
              ...(period.scope === "bot" ? { botId: input.botId } : {}),
              from: periodStartIso(nowMs, period.period),
              to: end,
            });
          }
        }),
      );
      if (Exit.isFailure(synced)) {
        return {
          kind: "unknown",
          reason: "Usage could not be confirmed from recorded runs",
        } satisfies UsageBudgetBlock;
      }
      const remote = yield* outstandingRemoteReservation(
        input.botId,
        hard,
        input.verifiedRemoteReservationAttempt,
      );
      if (remote !== undefined) return remote;
      const rollingBlock = yield* rollingCostBlock(
        input.botId,
        input.maxCostUnitsPerWindow,
        input.quotaWindowMs,
        nowMs,
        end,
      );
      if (rollingBlock !== undefined) return rollingBlock;
      const reservation = yield* checkOutstandingRoomReservation({ ...input, hard });
      if (reservation !== undefined) return reservation;
      for (const period of hard) {
        const totals = yield* sumWindow(
          input.botId,
          periodStartIso(nowMs, period.period),
          period.scope,
          end,
        );
        const alerts = evaluateWindow(period, totals);
        const first = alerts[0];
        if (first !== undefined) {
          const limit = first.limit === "cost" ? period.maxCostUnits : period.maxTokens;
          const block: UsageBudgetBlock = {
            kind: first.kind,
            reason: reasonFor(first.kind, first.limit),
            ...(limit !== null && limit > 0
              ? {
                  retry: {
                    kind: first.kind === "unknown" ? "settlement" : "window",
                    atMs: periodEndMs(nowMs, period.period),
                  },
                }
              : {}),
          };
          return block;
        }
      }
      return undefined;
    }),
  );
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
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const resolution =
        input.periods === undefined
          ? yield* configuredPeriods(input.botId)
          : { _tag: "confirmed" as const, periods: input.periods };
      const periods = resolution._tag === "confirmed" ? resolution.periods : [];
      if (periods.length === 0 || !(yield* tableExists("exodus_usage_cost_ledger"))) {
        return { alerts: [] as ReadonlyArray<UsageBudgetAlert> };
      }
      const now = yield* Clock.currentTimeMillis;
      const end = DateTime.formatIso(DateTime.makeUnsafe(now));
      const synced = yield* Effect.exit(
        Effect.forEach(periods, (period) =>
          syncUsageLedgerInTx({
            ...(period.scope === "bot" ? { botId: input.botId } : {}),
            from: periodStartIso(now, period.period),
            to: end,
          }),
        ),
      );
      if (Exit.isFailure(synced)) {
        return {
          alerts: periods.flatMap((period) => [
            ...(period.maxCostUnits === null
              ? []
              : [
                  {
                    period: period.period,
                    scope: period.scope,
                    limit: "cost" as const,
                    kind: "unknown" as const,
                  },
                ]),
            ...(period.maxTokens === null
              ? []
              : [
                  {
                    period: period.period,
                    scope: period.scope,
                    limit: "tokens" as const,
                    kind: "unknown" as const,
                  },
                ]),
          ]),
        };
      }
      const alerts: UsageBudgetAlert[] = [];
      for (const period of periods) {
        const totals = yield* sumWindow(
          input.botId,
          periodStartIso(now, period.period),
          period.scope,
          end,
        );
        const unsettled = yield* hasRemoteWorkReservationInTx({
          botId: input.botId,
          global: period.scope === "global",
        });
        const current = unsettled
          ? {
              ...totals,
              unknownCost: totals.unknownCost + 1,
              unknownTokens: totals.unknownTokens + 1,
            }
          : totals;
        for (const alert of evaluateWindow(period, current)) {
          alerts.push({ period: period.period, scope: period.scope, ...alert });
        }
      }
      return { alerts };
    }),
  );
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

const completenessOf = (rows: ReadonlyArray<UsageLedgerRow>): UsageCompleteness => {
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
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const header =
        "botId,runId,attemptId,occurredAt,inputTokens,outputTokens,costUnits,costState,tokenState";
      if (!(yield* tableExists("exodus_usage_cost_ledger"))) {
        return yield* new SqlError({
          reason: new UnknownError({
            cause: undefined,
            operation: "exportUsage",
            message: "The usage ledger is unavailable",
          }),
        });
      }
      yield* syncUsageLedgerInTx(input);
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
      })) satisfies ReadonlyArray<UsageLedgerRow>;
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
    }),
  );
});
