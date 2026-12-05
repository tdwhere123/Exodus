import type { ServerProvider } from "@exodus/contracts/host";
import {
  type AttributedUsageQueryResponse,
  type UsagePeriodBudgetSettings,
  type UsagePeriodSet,
  type UsageSummary,
  type UsageWindowBudget,
} from "@exodus/contracts/execution";
import { BotId } from "@exodus/contracts/protocol/identity";
import {
  aggregateAttributedUsage,
  summarizeUsageEntries,
  type AttributedTokenTotals,
  type AttributedUsageEntry,
  type AttributedUsageSummary,
} from "@exodus/shared/exodusUsageAttribution";

import type {
  AutomationCeilingDraft,
  UsageAttributionStatus,
  UsageBotBudgetDraft,
  UsageBreakdownRow,
  UsageBudgetReminder,
  UsagePeriodDraft,
  UsagePeriodSetDraft,
  UsagePricingState,
  UsageProviderQuota,
  UsageSettingsData,
  UsageTrendPoint,
  UsageWindowDays,
} from "../settingsTypes";
import {
  resolveUsageTotalsAndCompleteness,
  type UsageProjectionResult,
} from "./personaProfileAdapter";

export interface UsageAttributionState {
  readonly environmentId: string | null;
  readonly status: UsageAttributionStatus;
  readonly response: AttributedUsageQueryResponse | null;
}

export const EMPTY_USAGE_ATTRIBUTION: UsageAttributionState = {
  environmentId: null,
  status: "idle",
  response: null,
};

const EMPTY_PRICING: UsagePricingState = {
  status: "unknown",
  source: null,
  fetchedAt: null,
  knownModels: null,
};

export function loadingUsageAttribution(environmentId: string): UsageAttributionState {
  return { environmentId, status: "loading", response: null };
}

export function usageAttributionFromCommand(
  environmentId: string,
  result:
    | { readonly _tag: "Success"; readonly value: AttributedUsageQueryResponse }
    | { readonly _tag: "Failure" },
): UsageAttributionState {
  if (result._tag !== "Success") {
    return { environmentId, status: "unavailable", response: null };
  }
  return { environmentId, status: "ready", response: result.value };
}

export function botNamesFromProjection(
  bots:
    | Readonly<Record<string, { readonly botId: string; readonly name: string }>>
    | null
    | undefined,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  if (!bots) return names;
  for (const bot of Object.values(bots)) names.set(bot.botId, bot.name);
  return names;
}

export function runBotIdsFromAttribution(
  response: AttributedUsageQueryResponse | null | undefined,
): ReadonlyMap<string, string> {
  const owners = new Map<string, string>();
  if (!response) return owners;
  for (const entry of response.entries) owners.set(entry.runId, entry.botId);
  return owners;
}

function sumBucketTokens(bucket: UsageSummary["buckets"][number]): number {
  return (
    bucket.totals.uncachedInputTokens +
    bucket.totals.cachedInputTokens +
    bucket.totals.cacheCreationTokens +
    bucket.totals.outputTokens
  );
}

export function mapUsageFromSummary(input: {
  readonly windowDays: UsageWindowDays;
  readonly usageSummary: UsageSummary | null | undefined;
  readonly usageResolution: UsageProjectionResult;
  readonly isLoading?: boolean | undefined;
  readonly byBot?: ReadonlyArray<UsageBreakdownRow> | undefined;
  readonly botAttributionAvailable?: boolean | undefined;
  readonly attribution?: UsageAttributionState | undefined;
  readonly botNames?: ReadonlyMap<string, string> | undefined;
  readonly providers?:
    | ReadonlyArray<Pick<ServerProvider, "instanceId" | "displayName" | "driver" | "usageLimits">>
    | null
    | undefined;
}): UsageSettingsData {
  const summary = input.usageSummary;
  const completeness = input.usageResolution.completeness;
  const isComplete = completeness === "complete";
  const attributionRows = mapAttributionRows(input.attribution, input.botNames);
  const shared = {
    byBot: attributionRows?.byBot ?? input.byBot ?? [],
    byRun: attributionRows?.byRun ?? [],
    byAttempt: attributionRows?.byAttempt ?? [],
    trend: mapUsageTrend(summary, isComplete),
    providerQuotas: mapProviderQuotas(input.providers),
    pricing: mapUsagePricing(summary),
    botAttributionAvailable: attributionRows ? true : Boolean(input.botAttributionAvailable),
    attributionStatus:
      input.attribution?.status ?? (input.botAttributionAvailable ? "ready" : "idle"),
  } as const;

  if (!summary) {
    return {
      windowDays: input.windowDays,
      completeness,
      totalTokens: null,
      estimatedCostUsd: null,
      totalRecords: null,
      totalSessions: null,
      byModel: [],
      byProvider: [],
      ...shared,
      isLoading: input.isLoading,
    };
  }

  const byModelMap = new Map<
    string,
    {
      label: string;
      provider: string;
      tokens: number;
      incomplete: boolean;
      costUsd: number;
      unpriced: boolean;
      records: number;
    }
  >();
  const byProviderMap = new Map<
    string,
    {
      tokens: number;
      incomplete: boolean;
      costUsd: number;
      unpriced: boolean;
      records: number;
    }
  >();

  let totalCostUsd = 0;
  let hasUnpriced = false;
  let totalRecords = 0;
  let totalSessions = 0;

  for (const bucket of summary.buckets) {
    const tokens = sumBucketTokens(bucket);
    const bucketIncomplete = !isComplete || (bucket.incompleteRecords ?? 0) > 0;
    const bucketUnpriced = bucket.unpricedRecords > 0 || bucket.costSource === "unpriced";
    totalRecords += bucket.records;
    totalSessions += bucket.sessions;
    if (bucketUnpriced) {
      hasUnpriced = true;
    } else {
      totalCostUsd += bucket.costUsd;
    }

    const modelKey = `${bucket.provider}:${bucket.model}`;
    const existingModel = byModelMap.get(modelKey);
    if (existingModel) {
      existingModel.tokens += tokens;
      existingModel.incomplete = existingModel.incomplete || bucketIncomplete;
      existingModel.costUsd += bucketUnpriced ? 0 : bucket.costUsd;
      existingModel.unpriced = existingModel.unpriced || bucketUnpriced;
      existingModel.records += bucket.records;
    } else {
      byModelMap.set(modelKey, {
        label: bucket.model,
        provider: bucket.provider,
        tokens,
        incomplete: bucketIncomplete,
        costUsd: bucketUnpriced ? 0 : bucket.costUsd,
        unpriced: bucketUnpriced,
        records: bucket.records,
      });
    }

    const existingProvider = byProviderMap.get(bucket.provider);
    if (existingProvider) {
      existingProvider.tokens += tokens;
      existingProvider.incomplete = existingProvider.incomplete || bucketIncomplete;
      existingProvider.costUsd += bucketUnpriced ? 0 : bucket.costUsd;
      existingProvider.unpriced = existingProvider.unpriced || bucketUnpriced;
      existingProvider.records += bucket.records;
    } else {
      byProviderMap.set(bucket.provider, {
        tokens,
        incomplete: bucketIncomplete,
        costUsd: bucketUnpriced ? 0 : bucket.costUsd,
        unpriced: bucketUnpriced,
        records: bucket.records,
      });
    }
  }

  const byModel: UsageBreakdownRow[] = Array.from(byModelMap.entries())
    .sort(([, left], [, right]) => right.tokens - left.tokens)
    .map(([id, row]) => ({
      id,
      label: row.label,
      detail: row.provider,
      tokens: row.incomplete ? null : row.tokens,
      costUsd: row.incomplete || row.unpriced ? null : row.costUsd,
      records: row.records,
    }));

  const byProvider: UsageBreakdownRow[] = Array.from(byProviderMap.entries())
    .sort(([, left], [, right]) => right.tokens - left.tokens)
    .map(([provider, row]) => ({
      id: provider,
      label: provider,
      tokens: row.incomplete ? null : row.tokens,
      costUsd: row.incomplete || row.unpriced ? null : row.costUsd,
      records: row.records,
    }));

  return {
    windowDays: input.windowDays,
    completeness,
    totalTokens: input.usageResolution.totalTokens,
    estimatedCostUsd: isComplete && !hasUnpriced ? totalCostUsd : null,
    totalRecords: isComplete ? totalRecords : null,
    totalSessions: isComplete ? totalSessions : null,
    byModel,
    byProvider,
    ...shared,
    isLoading: input.isLoading,
  };
}

function attributedTokenTotal(totals: AttributedTokenTotals): number {
  // Reasoning tokens are already inside output for priced summaries. Keep the same sum here.
  return (
    totals.inputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + totals.outputTokens
  );
}

function tokensFromAttribution(summary: AttributedUsageSummary): number | null {
  if (summary.exactTotals === null) return null;
  return attributedTokenTotal(summary.exactTotals);
}

function recordsFromAttribution(summary: AttributedUsageSummary): number | null {
  if (summary.completeness !== "complete") return null;
  return summary.knownRunCount;
}

function breakdownFromAttribution(input: {
  readonly id: string;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly summary: AttributedUsageSummary;
  readonly workerAttempt?: boolean | undefined;
}): UsageBreakdownRow {
  return {
    id: input.id,
    label: input.label,
    ...(input.detail ? { detail: input.detail } : {}),
    tokens: tokensFromAttribution(input.summary),
    costUsd: null,
    records: recordsFromAttribution(input.summary),
    completeness: input.summary.completeness,
    ...(input.workerAttempt ? { workerAttempt: true } : {}),
  };
}

function sortByTokens(rows: readonly UsageBreakdownRow[]): UsageBreakdownRow[] {
  return [...rows].sort((left, right) => (right.tokens ?? -1) - (left.tokens ?? -1));
}

function mapAttributionRows(
  attribution: UsageAttributionState | undefined,
  botNames: ReadonlyMap<string, string> | undefined,
): {
  readonly byBot: readonly UsageBreakdownRow[];
  readonly byRun: readonly UsageBreakdownRow[];
  readonly byAttempt: readonly UsageBreakdownRow[];
} | null {
  if (!attribution || attribution.status !== "ready" || attribution.response === null) return null;
  const projected = aggregateAttributedUsage(attribution.response.entries);
  const nameOf = (botId: string) => botNames?.get(botId) ?? botId;
  const byBot = sortByTokens(
    projected.byBot.map((group) =>
      breakdownFromAttribution({
        id: group.botId,
        label: nameOf(group.botId),
        summary: group,
      }),
    ),
  );
  const runs = new Map<string, AttributedUsageEntry[]>();
  for (const entry of projected.botEntries) {
    const list = runs.get(entry.runId);
    if (list) list.push(entry);
    else runs.set(entry.runId, [entry]);
  }
  const byRun = sortByTokens(
    [...runs.entries()].map(([runId, entries]) => {
      const summary = summarizeUsageEntries(entries);
      const botId = entries[0]?.botId ?? runId;
      return breakdownFromAttribution({
        id: runId,
        label: runId,
        detail: nameOf(botId),
        summary,
      });
    }),
  );
  const byAttempt = sortByTokens(
    projected.byAttempt.map((group) => {
      const entries = projected.botEntries.filter(
        (entry) => entry.botId === group.botId && entry.attemptId === group.attemptId,
      );
      const workerAttempt =
        entries.length > 0 && entries.every((entry) => entry.bindingKind === "ephemeral_worker");
      return breakdownFromAttribution({
        id: `${group.botId}:${group.attemptId}`,
        label: group.attemptId,
        detail: nameOf(group.botId),
        summary: group,
        ...(workerAttempt ? { workerAttempt: true } : {}),
      });
    }),
  );
  return { byBot, byRun, byAttempt };
}

function mapUsageTrend(
  summary: UsageSummary | null | undefined,
  isComplete: boolean,
): readonly UsageTrendPoint[] {
  if (!summary) return [];
  const byDay = new Map<
    string,
    { tokens: number; costUsd: number; withholdTokens: boolean; withholdCost: boolean }
  >();
  for (const bucket of summary.buckets) {
    const current = byDay.get(bucket.day) ?? {
      tokens: 0,
      costUsd: 0,
      withholdTokens: false,
      withholdCost: false,
    };
    const bucketIncomplete = !isComplete || (bucket.incompleteRecords ?? 0) > 0;
    const bucketUnpriced = bucket.unpricedRecords > 0 || bucket.costSource === "unpriced";
    if (bucketIncomplete) current.withholdTokens = true;
    else current.tokens += sumBucketTokens(bucket);
    if (bucketIncomplete || bucketUnpriced) current.withholdCost = true;
    else current.costUsd += bucket.costUsd;
    byDay.set(bucket.day, current);
  }
  return [...byDay.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([day, point]) => ({
      id: day,
      label: day,
      tokens: point.withholdTokens ? null : point.tokens,
      costUsd: point.withholdCost ? null : point.costUsd,
    }));
}

function mapUsagePricing(summary: UsageSummary | null | undefined): UsagePricingState {
  if (!summary) return EMPTY_PRICING;
  const pricing = summary.pricing;
  if (pricing.status === "unavailable") {
    return {
      status: "unavailable",
      source: pricing.source,
      fetchedAt: pricing.fetchedAt,
      knownModels: null,
    };
  }
  return {
    status: pricing.status,
    source: pricing.source,
    fetchedAt: pricing.fetchedAt,
    knownModels: pricing.knownModels,
  };
}

export function mapProviderQuotas(
  providers:
    | ReadonlyArray<Pick<ServerProvider, "instanceId" | "displayName" | "driver" | "usageLimits">>
    | null
    | undefined,
): readonly UsageProviderQuota[] {
  if (!providers || providers.length === 0) return [];
  const rows: UsageProviderQuota[] = [];
  for (const provider of providers) {
    const label = provider.displayName ?? provider.driver;
    const limits = provider.usageLimits;
    if (limits === undefined) {
      rows.push({ id: provider.instanceId, label, usedPercent: null, status: "unknown" });
      continue;
    }
    if (limits.unavailable) {
      rows.push({
        id: provider.instanceId,
        label,
        usedPercent: null,
        status: "unavailable",
        ...(limits.unavailable.message ? { detail: limits.unavailable.message } : {}),
      });
      continue;
    }
    if (limits.windows.length === 0) {
      rows.push({
        id: provider.instanceId,
        label,
        usedPercent: null,
        status: limits.zeroSpendCap === true ? "zero-cap" : "unknown",
      });
      continue;
    }
    for (const window of limits.windows) {
      rows.push({
        id: `${provider.instanceId}:${window.id}`,
        label: `${label} · ${window.label}`,
        usedPercent: window.usedPercent,
        status: "measured",
      });
    }
  }
  return rows;
}

export interface UsageExportDocument {
  readonly windowDays: UsageWindowDays;
  readonly completeness: UsageSettingsData["completeness"];
  readonly totalTokens: number | null;
  readonly estimatedCostUsd: number | null;
  readonly byModel: readonly UsageBreakdownRow[];
  readonly byProvider: readonly UsageBreakdownRow[];
  readonly byBot: readonly UsageBreakdownRow[];
  readonly byRun: readonly UsageBreakdownRow[];
  readonly byAttempt: readonly UsageBreakdownRow[];
  readonly trend: readonly UsageTrendPoint[];
  readonly providerQuotas: readonly UsageProviderQuota[];
  readonly pricing: UsagePricingState;
}

export function usageExportDocument(usage: UsageSettingsData): UsageExportDocument {
  return {
    windowDays: usage.windowDays,
    completeness: usage.completeness,
    totalTokens: usage.totalTokens,
    estimatedCostUsd: usage.estimatedCostUsd,
    byModel: usage.byModel,
    byProvider: usage.byProvider,
    byBot: usage.byBot,
    byRun: usage.byRun,
    byAttempt: usage.byAttempt,
    trend: usage.trend,
    providerQuotas: usage.providerQuotas,
    pricing: usage.pricing,
  };
}

export function buildUsageExportJson(usage: UsageSettingsData): string {
  return JSON.stringify(usageExportDocument(usage), null, 2);
}

function csvCell(value: string | number | null): string {
  if (value === null) return "unknown";
  const text = String(value);
  if (/[",\n\r]/u.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function buildUsageExportCsv(usage: UsageSettingsData): string {
  const lines = ["section,id,label,detail,tokens,costUsd,records,completeness"];
  const pushRow = (
    section: string,
    row: {
      readonly id: string;
      readonly label: string;
      readonly detail?: string | undefined;
      readonly tokens: number | null;
      readonly costUsd: number | null;
      readonly records?: number | null | undefined;
      readonly completeness?: string | undefined;
    },
  ) => {
    lines.push(
      [
        section,
        row.id,
        row.label,
        row.detail ?? "",
        csvCell(row.tokens),
        csvCell(row.costUsd),
        csvCell(row.records ?? null),
        row.completeness ?? "",
      ].join(","),
    );
  };
  for (const row of usage.byModel) pushRow("model", row);
  for (const row of usage.byProvider) pushRow("provider", row);
  for (const row of usage.byBot) pushRow("bot", row);
  for (const row of usage.byRun) pushRow("run", row);
  for (const row of usage.byAttempt) pushRow("attempt", row);
  for (const point of usage.trend) {
    pushRow("trend", {
      id: point.id,
      label: point.label,
      tokens: point.tokens,
      costUsd: point.costUsd,
    });
  }
  for (const quota of usage.providerQuotas) {
    lines.push(
      [
        "quota",
        quota.id,
        quota.label,
        quota.detail ?? quota.status,
        "unknown",
        "unknown",
        csvCell(quota.status === "measured" ? quota.usedPercent : null),
        quota.status,
      ].join(","),
    );
  }
  return lines.join("\n");
}

export function resolveEnvironmentUsageSelection(input: {
  readonly environmentId: string | null;
  readonly selectedEnvironments: ReadonlyArray<{
    readonly environmentId: string;
    readonly error: string | null;
    readonly canReadDiagnostics: boolean;
    readonly summary: Parameters<typeof resolveUsageTotalsAndCompleteness>[0]["usageSummary"];
  }>;
  readonly isPending: boolean;
  readonly isPartial: boolean;
}) {
  const activeEnvUsage = input.environmentId
    ? (input.selectedEnvironments.find((env) => env.environmentId === input.environmentId) ?? null)
    : null;
  const usageSummary = activeEnvUsage?.summary ?? null;
  const derivedCompleteness =
    activeEnvUsage !== null &&
    (activeEnvUsage.error !== null || !activeEnvUsage.canReadDiagnostics || input.isPending)
      ? ("unknown" as const)
      : input.isPartial
        ? ("partial" as const)
        : undefined;
  return {
    usageSummary,
    usageResolution: resolveUsageTotalsAndCompleteness({
      usageSummary,
      ...(derivedCompleteness !== undefined ? { usageCompleteness: derivedCompleteness } : {}),
    }),
  };
}

const EMPTY_WINDOW_DRAFT: UsagePeriodDraft = {
  maxCostUnits: "",
  maxTokens: "",
  enforcement: "soft",
};

function windowDraft(window: UsageWindowBudget | null | undefined): UsagePeriodDraft {
  if (!window) return EMPTY_WINDOW_DRAFT;
  return {
    maxCostUnits: window.maxCostUnits === null ? "" : String(window.maxCostUnits),
    maxTokens: window.maxTokens === null ? "" : String(window.maxTokens),
    enforcement: window.enforcement,
  };
}

export function periodSetDraft(set: UsagePeriodSet | null | undefined): UsagePeriodSetDraft {
  return {
    day: windowDraft(set?.day),
    week: windowDraft(set?.week),
    month: windowDraft(set?.month),
  };
}

function parseCostCeiling(
  text: string,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+(?:\.\d+)?$/u.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return { ok: false };
  return { ok: true, value };
}

function parseTokenCeiling(
  text: string,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/u.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 0) return { ok: false };
  return { ok: true, value };
}

export function commitCostCeiling(
  text: string,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false } {
  return parseCostCeiling(text);
}

function commitWindow(
  draft: UsagePeriodDraft,
  prefix: string,
  fields: string[],
): UsageWindowBudget | null {
  const cost = parseCostCeiling(draft.maxCostUnits);
  const tokens = parseTokenCeiling(draft.maxTokens);
  if (!cost.ok) fields.push(`${prefix}.cost`);
  if (!tokens.ok) fields.push(`${prefix}.tokens`);
  if (!cost.ok || !tokens.ok) return null;
  if (cost.value === null && tokens.value === null) return null;
  return {
    maxCostUnits: cost.value,
    maxTokens: tokens.value,
    enforcement: draft.enforcement === "hard" ? "hard" : "soft",
  };
}

function commitPeriodSet(
  draft: UsagePeriodSetDraft,
  prefix: string,
  fields: string[],
): UsagePeriodSet | null {
  const day = commitWindow(draft.day, `${prefix}.day`, fields);
  const week = commitWindow(draft.week, `${prefix}.week`, fields);
  const month = commitWindow(draft.month, `${prefix}.month`, fields);
  if (day === null && week === null && month === null) return null;
  return { day, week, month };
}

export function commitUsagePeriodBudgets(input: {
  readonly global: UsagePeriodSetDraft;
  readonly bots: readonly Pick<UsageBotBudgetDraft, "botId" | "periods">[];
}):
  | { readonly ok: true; readonly value: UsagePeriodBudgetSettings }
  | { readonly ok: false; readonly fields: readonly string[] } {
  const fields: string[] = [];
  const global = commitPeriodSet(input.global, "global", fields) ?? {
    day: null,
    week: null,
    month: null,
  };
  const byBotEntries: Array<[BotId, UsagePeriodSet | null]> = [];
  for (const bot of input.bots) {
    const id = bot.botId.trim();
    if (id.length === 0) {
      fields.push("bot");
      continue;
    }
    byBotEntries.push([BotId.make(id), commitPeriodSet(bot.periods, `bot.${id}`, fields)]);
  }
  if (fields.length > 0) return { ok: false, fields };
  return { ok: true, value: { global, byBot: Object.fromEntries(byBotEntries) } };
}

const BUDGET_STOPS = {
  "Recorded usage has an unknown cost, so the limit cannot be confirmed": {
    kind: "unknown",
    limit: "cost",
  },
  "Recorded usage has an unknown token total, so the limit cannot be confirmed": {
    kind: "unknown",
    limit: "tokens",
  },
  "The configured cost limit is exhausted": { kind: "exceeded", limit: "cost" },
  "The configured token limit is exhausted": { kind: "exceeded", limit: "tokens" },
  "Usage budget settings could not be confirmed, so the task cannot start": {
    kind: "unknown",
    limit: "cost",
  },
  "The usage ledger is unavailable, so the cost limit cannot be confirmed": {
    kind: "unknown",
    limit: "cost",
  },
  "Usage could not be confirmed from recorded runs": { kind: "unknown", limit: "cost" },
  "The configured cost window cannot be confirmed": { kind: "unknown", limit: "cost" },
} as const satisfies Record<
  string,
  { kind: UsageBudgetReminder["kind"]; limit: UsageBudgetReminder["limit"] }
>;

/** Server stop reasons only. A cadence quota is not a cost reminder, and no reason invents a spent total of 0. */
export function budgetStopReminders(
  deliveries: ReadonlyArray<{
    readonly id: string;
    readonly status: string;
    readonly reason: string | null;
    readonly updatedAt: string;
    readonly grantId: string | null;
  }>,
): readonly UsageBudgetReminder[] {
  return deliveries
    .flatMap((delivery) => {
      if (delivery.status !== "suppressed_quota" || delivery.reason === null) return [];
      const stop = BUDGET_STOPS[delivery.reason as keyof typeof BUDGET_STOPS];
      if (!stop) return [];
      return [
        {
          id: delivery.id,
          scope: "automation" as const,
          period: "sliding" as const,
          limit: stop.limit,
          kind: stop.kind,
          ceiling: null,
          measured: null,
          detail: delivery.grantId ? `${delivery.grantId}: ${delivery.reason}` : delivery.reason,
          updatedAt: delivery.updatedAt,
        },
      ];
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, 8)
    .map(({ updatedAt, ...reminder }) => {
      void updatedAt;
      return reminder;
    });
}

/** Keep a row the user already changed. New ids take the host snapshot. */
export function mergeBotBudgetDrafts(
  current: readonly UsageBotBudgetDraft[],
  next: readonly UsageBotBudgetDraft[],
): readonly UsageBotBudgetDraft[] {
  const edited = new Map(current.map((bot) => [bot.botId, bot]));
  return next.map((bot) => {
    const previous = edited.get(bot.botId);
    return previous === undefined ? bot : { ...bot, periods: previous.periods };
  });
}

export function mergeAutomationDrafts(
  current: readonly AutomationCeilingDraft[],
  next: readonly AutomationCeilingDraft[],
): readonly AutomationCeilingDraft[] {
  const edited = new Map(current.map((grant) => [grant.grantId, grant]));
  return next.map((grant) => {
    const previous = edited.get(grant.grantId);
    if (previous === undefined || previous.maxCostUnits === previous.baseline) return grant;
    return {
      ...grant,
      maxCostUnits: previous.maxCostUnits,
      baseline: previous.baseline,
      revision: previous.revision,
    };
  });
}
