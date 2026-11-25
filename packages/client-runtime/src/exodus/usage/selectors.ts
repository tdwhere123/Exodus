import type { ProviderInstanceId, RunId, ThreadId, TurnTokenUsage } from "@exodus/contracts";
import type {
  BotId,
  ConversationId,
  ExecutionCallerContext,
  ObservationSubscriptionId,
  WorkAttemptId,
} from "@exodus/contracts/exodus";

export type UsageBindingKind = ExecutionCallerContext["kind"];
export type RunUsageStatus = "complete" | "partial" | "unavailable";
export type UsageCompleteness = "complete" | "partial" | "unknown";

export interface AttributedTokenTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly reasoningTokens: number;
}

export interface BotAttributedUsageEntry {
  readonly attributionKind?: "bot_run";
  readonly botId: BotId;
  readonly runId: RunId;
  readonly attemptId: WorkAttemptId | null;
  readonly providerInstanceId: ProviderInstanceId;
  readonly conversationId: ConversationId;
  readonly bindingKind: UsageBindingKind;
  readonly threadId: ThreadId;
  readonly usageStatus: RunUsageStatus;
  readonly tokens: AttributedTokenTotals | null;
}

export interface BotlessObservationUsageEntry {
  readonly attributionKind: "botless_observation" | "deterministic_step";
  readonly botId: null;
  readonly runId: RunId | null;
  readonly attemptId: WorkAttemptId | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly subscriptionId?: ObservationSubscriptionId;
  readonly workflowName?: string | null;
  readonly stepCount?: number;
}

export type UsageAttributionRecord = BotAttributedUsageEntry | BotlessObservationUsageEntry;

export interface UsageAttributionFilter {
  readonly botId?: BotId | null;
  readonly runId?: RunId;
  readonly attemptId?: WorkAttemptId | null;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly bindingKind?: UsageBindingKind;
}

export interface AttributedUsageSummary {
  /** Sum of reported counters when at least one run has reported tokens, or 0 for 0 Bot runs. Null when all runs are unknown. */
  readonly knownTotals: AttributedTokenTotals | null;
  /** Exact totals only when completeness === "complete". Null whenever partial or unknown runs exist. */
  readonly exactTotals: AttributedTokenTotals | null;
  readonly knownRunCount: number;
  readonly partialRunCount: number;
  readonly unknownRunCount: number;
  readonly totalRunCount: number;
  readonly completeness: UsageCompleteness;
  readonly hasUnknownUsage: boolean;
}

export interface AttributedUsageBucket extends AttributedUsageSummary {
  readonly botId: BotId;
  readonly runId: RunId;
  readonly attemptId: WorkAttemptId | null;
  readonly providerInstanceId: ProviderInstanceId;
}

export interface BotUsageGroup extends AttributedUsageSummary {
  readonly botId: BotId;
}

export interface ProviderInstanceUsageGroup extends AttributedUsageSummary {
  readonly providerInstanceId: ProviderInstanceId;
}

export interface AttemptUsageGroup extends AttributedUsageSummary {
  readonly botId: BotId;
  readonly attemptId: WorkAttemptId;
}

export interface AttributedUsageProjection {
  readonly botEntries: ReadonlyArray<BotAttributedUsageEntry>;
  readonly botlessEntries: ReadonlyArray<BotlessObservationUsageEntry>;
  readonly botlessObservationCount: number;
  readonly deterministicStepCount: number;
  readonly buckets: ReadonlyArray<AttributedUsageBucket>;
  readonly byBot: ReadonlyArray<BotUsageGroup>;
  readonly byProviderInstance: ReadonlyArray<ProviderInstanceUsageGroup>;
  readonly byAttempt: ReadonlyArray<AttemptUsageGroup>;
  readonly rollup: AttributedUsageSummary;
}

export interface UsageProjectionState {
  readonly botEntries: Readonly<Record<string, BotAttributedUsageEntry>>;
  readonly botlessEntries: Readonly<Record<string, BotlessObservationUsageEntry>>;
}

export const emptyUsageProjectionState: UsageProjectionState = {
  botEntries: {},
  botlessEntries: {},
};

function zeroTotals(): {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  reasoningTokens: number;
} {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
  };
}

function addReported(target: ReturnType<typeof zeroTotals>, usage: TurnTokenUsage): void {
  if (usage.inputTokens !== undefined) target.inputTokens += usage.inputTokens;
  if (usage.outputTokens !== undefined) target.outputTokens += usage.outputTokens;
  if (usage.cachedInputTokens !== undefined) target.cachedInputTokens += usage.cachedInputTokens;
  if (usage.cacheCreationTokens !== undefined) {
    target.cacheCreationTokens += usage.cacheCreationTokens;
  }
  if (usage.reasoningTokens !== undefined) target.reasoningTokens += usage.reasoningTokens;
}

function addTotals(
  left: AttributedTokenTotals,
  right: AttributedTokenTotals,
): AttributedTokenTotals {
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
    cacheCreationTokens: left.cacheCreationTokens + right.cacheCreationTokens,
    reasoningTokens: left.reasoningTokens + right.reasoningTokens,
  };
}

function completenessOf(
  knownRunCount: number,
  partialRunCount: number,
  unknownRunCount: number,
): UsageCompleteness {
  if (knownRunCount === 0 && unknownRunCount === 0) return "complete";
  if (knownRunCount === 0) return "unknown";
  if (partialRunCount > 0 || unknownRunCount > 0) return "partial";
  return "complete";
}

export function isBotAttributedUsageEntry(
  record: UsageAttributionRecord,
): record is BotAttributedUsageEntry {
  return record.botId !== null;
}

export function deriveRunUsageFromTurns(turns: ReadonlyArray<TurnTokenUsage | null | undefined>): {
  readonly usageStatus: RunUsageStatus;
  readonly tokens: AttributedTokenTotals | null;
} {
  if (turns.length === 0) return { usageStatus: "unavailable", tokens: null };
  let unavailable = false;
  let partial = false;
  const totals = zeroTotals();
  for (const turn of turns) {
    if (turn === null || turn === undefined || turn.usageStatus === "unavailable") {
      unavailable = true;
      continue;
    }
    if (turn.usageStatus === "partial") partial = true;
    addReported(totals, turn);
  }
  if (unavailable) return { usageStatus: "unavailable", tokens: null };
  return { usageStatus: partial ? "partial" : "complete", tokens: totals };
}

export function summarizeUsageEntries(
  entries: ReadonlyArray<BotAttributedUsageEntry>,
): AttributedUsageSummary {
  let knownRunCount = 0;
  let partialRunCount = 0;
  let unknownRunCount = 0;
  let knownSum: AttributedTokenTotals = zeroTotals();

  for (const entry of entries) {
    if (entry.usageStatus === "unavailable" || entry.tokens === null) {
      unknownRunCount += 1;
      continue;
    }
    knownRunCount += 1;
    if (entry.usageStatus === "partial") partialRunCount += 1;
    knownSum = addTotals(knownSum, entry.tokens);
  }

  const completeness = completenessOf(knownRunCount, partialRunCount, unknownRunCount);
  const knownTotals = completeness === "unknown" ? null : knownSum;
  const exactTotals = completeness === "complete" ? knownSum : null;

  return {
    knownTotals,
    exactTotals,
    knownRunCount,
    partialRunCount,
    unknownRunCount,
    totalRunCount: entries.length,
    completeness,
    hasUnknownUsage: unknownRunCount > 0,
  };
}

function matchesBotEntryFilter(
  entry: BotAttributedUsageEntry,
  filter: UsageAttributionFilter,
): boolean {
  if (filter.botId === null) return false;
  if (filter.botId !== undefined && entry.botId !== filter.botId) return false;
  if (filter.runId !== undefined && entry.runId !== filter.runId) return false;
  if ("attemptId" in filter && entry.attemptId !== filter.attemptId) return false;
  if (
    filter.providerInstanceId !== undefined &&
    entry.providerInstanceId !== filter.providerInstanceId
  ) {
    return false;
  }
  if (filter.bindingKind !== undefined && entry.bindingKind !== filter.bindingKind) return false;
  return true;
}

function matchesBotlessEntryFilter(
  entry: BotlessObservationUsageEntry,
  filter: UsageAttributionFilter,
): boolean {
  if (filter.botId !== undefined && filter.botId !== null) return false;
  if (filter.runId !== undefined && entry.runId !== filter.runId) return false;
  if ("attemptId" in filter && entry.attemptId !== filter.attemptId) return false;
  if (
    filter.providerInstanceId !== undefined &&
    entry.providerInstanceId !== filter.providerInstanceId
  ) {
    return false;
  }
  if (filter.bindingKind !== undefined) return false;
  return true;
}

function groupByKey<T, G>(
  items: ReadonlyArray<T>,
  keyOf: (item: T) => string,
  buildGroup: (groupItems: ReadonlyArray<T>) => G,
): ReadonlyArray<G> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [item]);
    else list.push(item);
  }
  return [...groups.entries()]
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([, groupItems]) => buildGroup(groupItems));
}

function fourDimensionalKey(entry: BotAttributedUsageEntry): string {
  return `${entry.botId}\0${entry.runId}\0${entry.attemptId ?? ""}\0${entry.providerInstanceId}`;
}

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
      botEntries[fourDimensionalKey(record)] = record;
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
      !isBotAttributedUsageEntry(record) && matchesBotlessEntryFilter(record, filter),
  );
}

export function aggregateAttributedUsage(
  records: ReadonlyArray<UsageAttributionRecord>,
  filter: UsageAttributionFilter = {},
): AttributedUsageProjection {
  const botEntries = records.filter(
    (record): record is BotAttributedUsageEntry =>
      isBotAttributedUsageEntry(record) && matchesBotEntryFilter(record, filter),
  );
  const botlessEntries = selectBotlessObservationEntries(records, filter);

  const buckets = groupByKey(botEntries, fourDimensionalKey, (group) => {
    const first = group[0]!;
    return {
      botId: first.botId,
      runId: first.runId,
      attemptId: first.attemptId,
      providerInstanceId: first.providerInstanceId,
      ...summarizeUsageEntries(group),
    } satisfies AttributedUsageBucket;
  });

  const byBot = groupByKey(
    botEntries,
    (entry) => entry.botId,
    (group) => ({ botId: group[0]!.botId, ...summarizeUsageEntries(group) }),
  );

  const byProviderInstance = groupByKey(
    botEntries,
    (entry) => entry.providerInstanceId,
    (group) => ({
      providerInstanceId: group[0]!.providerInstanceId,
      ...summarizeUsageEntries(group),
    }),
  );

  const attemptEntries = botEntries.filter(
    (entry): entry is BotAttributedUsageEntry & { readonly attemptId: WorkAttemptId } =>
      entry.attemptId !== null,
  );
  const byAttempt = groupByKey(
    attemptEntries,
    (entry) => `${entry.botId}\0${entry.attemptId}`,
    (group) => ({
      botId: group[0]!.botId,
      attemptId: group[0]!.attemptId,
      ...summarizeUsageEntries(group),
    }),
  );

  let botlessObservationCount = 0;
  let deterministicStepCount = 0;
  for (const entry of botlessEntries) {
    const count = entry.stepCount ?? 1;
    if (entry.attributionKind === "botless_observation") botlessObservationCount += count;
    else deterministicStepCount += count;
  }

  return {
    botEntries,
    botlessEntries,
    botlessObservationCount,
    deterministicStepCount,
    buckets,
    byBot,
    byProviderInstance,
    byAttempt,
    rollup: summarizeUsageEntries(botEntries),
  };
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
