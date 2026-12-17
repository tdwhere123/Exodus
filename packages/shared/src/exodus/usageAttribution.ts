import type {
  ProviderInstanceId,
  RunId,
  ThreadId,
  BotId,
  ConversationId,
  ObservationSubscriptionId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { TurnTokenUsage, UsageDay, UsageSummaryInput } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";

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

export interface AttributedUsageEntry {
  readonly day?: UsageDay;
  readonly attributionKind?: "bot_run";
  readonly botId: BotId;
  readonly runId: RunId;
  readonly attemptId: WorkAttemptId | null;
  readonly providerInstanceId: ProviderInstanceId;
  readonly conversationId: ConversationId | null;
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

export type UsageAttributionRecord = AttributedUsageEntry | BotlessObservationUsageEntry;

export interface AttributedUsageFilter {
  readonly window?:
    | (Pick<UsageSummaryInput, "sinceDay" | "untilDay" | "timeZone"> & {
        readonly activitySinceDay?: UsageDay;
      })
    | undefined;
  readonly botId?: BotId | undefined;
  readonly runId?: RunId | undefined;
  readonly attemptId?: WorkAttemptId | null | undefined;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
}

export interface UsageAttributionFilter extends Omit<AttributedUsageFilter, "botId"> {
  readonly botId?: BotId | null | undefined;
  readonly bindingKind?: UsageBindingKind | undefined;
}

export interface AttributedUsageCounts {
  readonly knownTotals: AttributedTokenTotals | null;
  readonly knownRunCount: number;
  readonly partialRunCount: number;
  readonly unknownRunCount: number;
  readonly completeness: UsageCompleteness;
}

export interface AttributedUsageSummary extends AttributedUsageCounts {
  /** Sum of reported counters when at least one run has reported tokens, or 0 for 0 Bot runs. Null when all runs are unknown. */
  readonly knownTotals: AttributedTokenTotals | null;
  /** Exact totals only when completeness === "complete". Null whenever partial or unknown runs exist. */
  readonly exactTotals: AttributedTokenTotals | null;
  readonly totalRunCount: number;
  readonly hasUnknownUsage: boolean;
}

export interface AttributedUsageBucket extends AttributedUsageCounts {
  readonly botId: BotId;
  readonly runId: RunId;
  readonly attemptId: WorkAttemptId | null;
  readonly providerInstanceId: ProviderInstanceId;
}

export interface AttributedUsageSummaryBucket extends AttributedUsageSummary {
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

export interface AttributedUsageResult {
  readonly sentByDay?: ReadonlyArray<{ readonly day: UsageDay; readonly count: number }>;
  readonly mainMessageCounts?: ReadonlyArray<{ readonly botId: BotId; readonly count: number }>;
  readonly entries: ReadonlyArray<AttributedUsageEntry>;
  readonly buckets: ReadonlyArray<AttributedUsageBucket>;
  readonly rollup: AttributedUsageCounts;
}

export interface AttributedUsageProjection {
  readonly botEntries: ReadonlyArray<AttributedUsageEntry>;
  readonly botlessEntries: ReadonlyArray<BotlessObservationUsageEntry>;
  readonly botlessObservationCount: number;
  readonly deterministicStepCount: number;
  readonly buckets: ReadonlyArray<AttributedUsageSummaryBucket>;
  readonly byBot: ReadonlyArray<BotUsageGroup>;
  readonly byProviderInstance: ReadonlyArray<ProviderInstanceUsageGroup>;
  readonly byAttempt: ReadonlyArray<AttemptUsageGroup>;
  readonly rollup: AttributedUsageSummary;
}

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

function addKnownTotals(
  target: AttributedTokenTotals,
  tokens: AttributedTokenTotals,
): AttributedTokenTotals {
  return {
    inputTokens: target.inputTokens + tokens.inputTokens,
    outputTokens: target.outputTokens + tokens.outputTokens,
    cachedInputTokens: target.cachedInputTokens + tokens.cachedInputTokens,
    cacheCreationTokens: target.cacheCreationTokens + tokens.cacheCreationTokens,
    reasoningTokens: target.reasoningTokens + tokens.reasoningTokens,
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
): record is AttributedUsageEntry {
  return record.botId !== null;
}

// Unknown usage stays `tokens: null`. A reported 0 is complete.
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

export function summarizeAttributedUsageCounts(
  entries: ReadonlyArray<Pick<AttributedUsageEntry, "usageStatus" | "tokens">>,
): AttributedUsageCounts {
  let knownRunCount = 0;
  let partialRunCount = 0;
  let unknownRunCount = 0;
  let knownTotals = zeroTotals();

  for (const entry of entries) {
    if (entry.usageStatus === "unavailable" || entry.tokens === null) {
      unknownRunCount += 1;
      continue;
    }
    knownRunCount += 1;
    if (entry.usageStatus === "partial") partialRunCount += 1;
    knownTotals = addKnownTotals(knownTotals, entry.tokens);
  }

  const completeness = completenessOf(knownRunCount, partialRunCount, unknownRunCount);
  return {
    knownTotals: completeness === "unknown" ? null : knownTotals,
    knownRunCount,
    partialRunCount,
    unknownRunCount,
    completeness,
  };
}

export function summarizeUsageEntries(
  entries: ReadonlyArray<Pick<AttributedUsageEntry, "usageStatus" | "tokens">>,
): AttributedUsageSummary {
  const counts = summarizeAttributedUsageCounts(entries);
  return {
    ...counts,
    exactTotals: counts.completeness === "complete" ? counts.knownTotals : null,
    totalRunCount: entries.length,
    hasUnknownUsage: counts.unknownRunCount > 0,
  };
}

export function attributedUsageBucketKey(
  entry: Pick<AttributedUsageEntry, "botId" | "runId" | "attemptId" | "providerInstanceId">,
): string {
  return `${entry.botId}\0${entry.runId}\0${entry.attemptId ?? ""}\0${entry.providerInstanceId}`;
}

export function rollupAttributedUsageCountsBuckets(
  entries: ReadonlyArray<AttributedUsageEntry>,
): Array<AttributedUsageBucket> {
  return groupByKey(
    entries,
    attributedUsageBucketKey,
    (group) => {
      const first = group[0]!;
      return {
        botId: first.botId,
        runId: first.runId,
        attemptId: first.attemptId,
        providerInstanceId: first.providerInstanceId,
        ...summarizeAttributedUsageCounts(group),
      };
    },
    false,
  );
}

function matchesBotUsageFilter(
  entry: AttributedUsageEntry,
  filter: UsageAttributionFilter,
): boolean {
  if (filter.botId === null) return false;
  if (filter.botId !== undefined && entry.botId !== filter.botId) return false;
  if (filter.runId !== undefined && entry.runId !== filter.runId) return false;
  if (filter.attemptId !== undefined && entry.attemptId !== filter.attemptId) return false;
  if (
    filter.providerInstanceId !== undefined &&
    entry.providerInstanceId !== filter.providerInstanceId
  ) {
    return false;
  }
  if (filter.bindingKind !== undefined && entry.bindingKind !== filter.bindingKind) return false;
  return true;
}

export function matchesBotlessUsageFilter(
  entry: BotlessObservationUsageEntry,
  filter: UsageAttributionFilter,
): boolean {
  if (filter.botId !== undefined && filter.botId !== null) return false;
  if (filter.runId !== undefined && entry.runId !== filter.runId) return false;
  if (filter.attemptId !== undefined && entry.attemptId !== filter.attemptId) return false;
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
  sortKeys = true,
): Array<G> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [item]);
    else list.push(item);
  }
  const entries = [...groups.entries()];
  if (sortKeys) {
    entries.sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey));
  }
  return entries.map(([, groupItems]) => buildGroup(groupItems));
}

export function aggregateAttributedUsage(
  records: ReadonlyArray<UsageAttributionRecord>,
  filter: UsageAttributionFilter = {},
): AttributedUsageProjection {
  const botEntries = records.filter(
    (record): record is AttributedUsageEntry =>
      isBotAttributedUsageEntry(record) && matchesBotUsageFilter(record, filter),
  );
  const botlessEntries = records.filter(
    (record): record is BotlessObservationUsageEntry =>
      !isBotAttributedUsageEntry(record) && matchesBotlessUsageFilter(record, filter),
  );

  const buckets = groupByKey(botEntries, attributedUsageBucketKey, (group) => {
    const first = group[0]!;
    return {
      botId: first.botId,
      runId: first.runId,
      attemptId: first.attemptId,
      providerInstanceId: first.providerInstanceId,
      ...summarizeUsageEntries(group),
    } satisfies AttributedUsageSummaryBucket;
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
    (entry): entry is AttributedUsageEntry & { readonly attemptId: WorkAttemptId } =>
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
