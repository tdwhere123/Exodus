import * as Schema from "effect/Schema";

import { UsageCompleteness } from "./exodusUsage.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import { IsoDateTime } from "../../protocol/identity/baseSchemas.ts";

const finiteAtLeastZero = Schema.Number.check(
  Schema.makeFilter((value: number) => Number.isFinite(value) && value >= 0, {
    expected: "a finite number >= 0",
  }),
);

export const UsageWindowBudget = Schema.Struct({
  maxCostUnits: Schema.NullOr(finiteAtLeastZero),
  maxTokens: Schema.NullOr(finiteAtLeastZero),
  enforcement: Schema.Literals(["hard", "soft"]),
});
export type UsageWindowBudget = typeof UsageWindowBudget.Type;

export const UsagePeriodSet = Schema.Struct({
  day: Schema.NullOr(UsageWindowBudget),
  week: Schema.NullOr(UsageWindowBudget),
  month: Schema.NullOr(UsageWindowBudget),
});
export type UsagePeriodSet = typeof UsagePeriodSet.Type;

export const UsagePeriodBudgetSettings = Schema.Struct({
  global: UsagePeriodSet,
  byBot: Schema.Record(BotId, Schema.NullOr(UsagePeriodSet)),
});
export type UsagePeriodBudgetSettings = typeof UsagePeriodBudgetSettings.Type;

export const EMPTY_USAGE_PERIOD_BUDGETS: UsagePeriodBudgetSettings = {
  global: { day: null, week: null, month: null },
  byBot: {},
};

export const UsageExportRequest = Schema.Struct({
  format: Schema.Literals(["csv", "json"]),
  botId: Schema.optionalKey(BotId),
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
});
export type UsageExportRequest = typeof UsageExportRequest.Type;

export const UsageExportResponse = Schema.Struct({
  format: Schema.Literals(["csv", "json"]),
  body: Schema.String,
  completeness: UsageCompleteness,
});
export type UsageExportResponse = typeof UsageExportResponse.Type;
