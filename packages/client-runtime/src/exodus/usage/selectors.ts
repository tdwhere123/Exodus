import type { EnvironmentAuthorizationError, ProviderInstanceId, RunId } from "@exodus/contracts";
import {
  type AttributedUsageQueryRequest,
  type AttributedUsageQueryResponse,
  type BotId,
  EXODUS_USAGE_QUERY_METHODS,
  type InternalFault,
  type WorkAttemptId,
} from "@exodus/contracts/exodus";
import type * as Effect from "effect/Effect";
import {
  aggregateAttributedUsage,
  attributedUsageBucketKey,
  deriveRunUsageFromTurns,
  isBotAttributedUsageEntry,
  matchesBotlessUsageFilter,
  summarizeUsageEntries,
  type AttemptUsageGroup,
  type AttributedTokenTotals,
  type AttributedUsageEntry,
  type AttributedUsageProjection,
  type AttributedUsageSummary,
  type AttributedUsageSummaryBucket,
  type BotlessObservationUsageEntry,
  type BotUsageGroup,
  type ProviderInstanceUsageGroup,
  type RunUsageStatus,
  type UsageAttributionFilter,
  type UsageAttributionRecord,
  type UsageBindingKind,
  type UsageCompleteness,
} from "@exodus/shared/exodusUsageAttribution";

export type BotAttributedUsageEntry = AttributedUsageEntry;
export type AttributedUsageBucket = AttributedUsageSummaryBucket;
export type {
  AttemptUsageGroup,
  AttributedTokenTotals,
  AttributedUsageProjection,
  AttributedUsageSummary,
  BotlessObservationUsageEntry,
  BotUsageGroup,
  ProviderInstanceUsageGroup,
  RunUsageStatus,
  UsageAttributionFilter,
  UsageAttributionRecord,
  UsageBindingKind,
  UsageCompleteness,
};
export {
  aggregateAttributedUsage,
  deriveRunUsageFromTurns,
  isBotAttributedUsageEntry,
  summarizeUsageEntries,
};

export interface UsageProjectionState {
  readonly botEntries: Readonly<Record<string, BotAttributedUsageEntry>>;
  readonly botlessEntries: Readonly<Record<string, BotlessObservationUsageEntry>>;
}

export const emptyUsageProjectionState: UsageProjectionState = {
  botEntries: {},
  botlessEntries: {},
};

function botlessEntryKey(entry: BotlessObservationUsageEntry, index: number): string {
  return [
    entry.attributionKind,
    entry.subscriptionId ?? "",
    entry.workflowName ?? "",
    entry.runId ?? "",
    entry.attemptId ?? "",
    String(index),
  ].join("\0");
}

export function buildUsageProjectionState(
  records: ReadonlyArray<UsageAttributionRecord>,
): UsageProjectionState {
  return upsertUsageAttributionRecords(emptyUsageProjectionState, records);
}

export function upsertUsageAttributionRecords(
  state: UsageProjectionState,
  records: ReadonlyArray<UsageAttributionRecord>,
): UsageProjectionState {
  const botEntries = { ...state.botEntries };
  const botlessEntries = { ...state.botlessEntries };
  let botlessIndex = Object.keys(botlessEntries).length;

  for (const record of records) {
    if (isBotAttributedUsageEntry(record)) {
      botEntries[attributedUsageBucketKey(record)] = record;
    } else {
      botlessEntries[botlessEntryKey(record, botlessIndex)] = record;
      botlessIndex += 1;
    }
  }

  return { botEntries, botlessEntries };
}

export function selectBotlessObservationEntries(
  records: ReadonlyArray<UsageAttributionRecord>,
  filter: UsageAttributionFilter = {},
): ReadonlyArray<BotlessObservationUsageEntry> {
  return records.filter(
    (record): record is BotlessObservationUsageEntry =>
      !isBotAttributedUsageEntry(record) && matchesBotlessUsageFilter(record, filter),
  );
}

export function selectAttributedUsageFromState(
  state: UsageProjectionState,
  filter: UsageAttributionFilter = {},
): AttributedUsageProjection {
  return aggregateAttributedUsage(
    [...Object.values(state.botEntries), ...Object.values(state.botlessEntries)],
    filter,
  );
}

export function selectBotUsageSummary(
  records: ReadonlyArray<UsageAttributionRecord>,
  botId: BotId,
  filter: Omit<UsageAttributionFilter, "botId"> = {},
): AttributedUsageSummary {
  return aggregateAttributedUsage(records, { ...filter, botId }).rollup;
}

export function selectRunUsageSummary(
  records: ReadonlyArray<UsageAttributionRecord>,
  runId: RunId,
): AttributedUsageSummary {
  return aggregateAttributedUsage(records, { runId }).rollup;
}

export function selectAttemptUsageSummary(
  records: ReadonlyArray<UsageAttributionRecord>,
  attemptId: WorkAttemptId,
): AttributedUsageSummary {
  return aggregateAttributedUsage(records, { attemptId }).rollup;
}

export function selectProviderInstanceUsageSummary(
  records: ReadonlyArray<UsageAttributionRecord>,
  providerInstanceId: ProviderInstanceId,
): AttributedUsageSummary {
  return aggregateAttributedUsage(records, { providerInstanceId }).rollup;
}

export type UsageQueryRpcFailure = EnvironmentAuthorizationError | InternalFault;

export interface UsageQueryTransport<E = UsageQueryRpcFailure> {
  readonly query: (
    request?: AttributedUsageQueryRequest,
  ) => Effect.Effect<AttributedUsageQueryResponse, E>;
}

export function createUsageQueryInvoker<E = UsageQueryRpcFailure>(
  request: <Req, Res>(method: string, payload: Req) => Effect.Effect<Res, E>,
): UsageQueryTransport<E> {
  return {
    query: (payload = {}) => request(EXODUS_USAGE_QUERY_METHODS.query, payload),
  };
}
