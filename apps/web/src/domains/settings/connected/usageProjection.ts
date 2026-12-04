import type { UsageSummary } from "@exodus/contracts/execution";

import type { UsageBreakdownRow, UsageSettingsData, UsageWindowDays } from "../settingsTypes";
import {
  resolveUsageTotalsAndCompleteness,
  type UsageProjectionResult,
} from "./personaProfileAdapter";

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
}): UsageSettingsData {
  const summary = input.usageSummary;
  const completeness = input.usageResolution.completeness;
  const isComplete = completeness === "complete";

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
      byBot: input.byBot ?? [],
      botAttributionAvailable: Boolean(input.botAttributionAvailable),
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
    byBot: input.byBot ?? [],
    botAttributionAvailable: Boolean(input.botAttributionAvailable),
    isLoading: input.isLoading,
  };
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
