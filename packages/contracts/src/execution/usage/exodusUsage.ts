import * as Schema from "effect/Schema";

import { UsageDay } from "./usage.ts";

import { NonNegativeInt, RunId, ThreadId } from "../../protocol/identity/baseSchemas.ts";
import { ProviderInstanceId } from "../../protocol/identity/providerInstance.ts";
import { BotId, ConversationId, WorkAttemptId } from "../../protocol/identity/ids.ts";

export const UsageBindingKind = Schema.Literals([
  "bot_main",
  "room_member",
  "bot_fork",
  "ephemeral_worker",
]);
export type UsageBindingKind = typeof UsageBindingKind.Type;

export const RunUsageStatus = Schema.Literals(["complete", "partial", "unavailable"]);
export type RunUsageStatus = typeof RunUsageStatus.Type;

export const UsageCompleteness = Schema.Literals(["complete", "partial", "unknown"]);
export type UsageCompleteness = typeof UsageCompleteness.Type;

export const AttributedTokenTotals = Schema.Struct({
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  cacheCreationTokens: NonNegativeInt,
  reasoningTokens: NonNegativeInt,
});
export type AttributedTokenTotals = typeof AttributedTokenTotals.Type;

export const AttributedUsageEntry = Schema.Struct({
  day: Schema.optionalKey(UsageDay),
  botId: BotId,
  runId: RunId,
  attemptId: Schema.NullOr(WorkAttemptId),
  providerInstanceId: ProviderInstanceId,
  conversationId: Schema.NullOr(ConversationId),
  bindingKind: UsageBindingKind,
  threadId: ThreadId,
  usageStatus: RunUsageStatus,
  tokens: Schema.NullOr(AttributedTokenTotals),
});
export type AttributedUsageEntry = typeof AttributedUsageEntry.Type;

const AttributedUsageCountsFields = {
  knownTotals: Schema.NullOr(AttributedTokenTotals),
  knownRunCount: NonNegativeInt,
  partialRunCount: NonNegativeInt,
  unknownRunCount: NonNegativeInt,
  completeness: UsageCompleteness,
} as const;

export const AttributedUsageCounts = Schema.Struct(AttributedUsageCountsFields);
export type AttributedUsageCounts = typeof AttributedUsageCounts.Type;

export const AttributedUsageBucket = Schema.Struct({
  botId: BotId,
  runId: RunId,
  attemptId: Schema.NullOr(WorkAttemptId),
  providerInstanceId: ProviderInstanceId,
  ...AttributedUsageCountsFields,
});
export type AttributedUsageBucket = typeof AttributedUsageBucket.Type;

const AttributionCalendarWindow = Schema.Struct({
  activitySinceDay: Schema.optionalKey(UsageDay),
  sinceDay: UsageDay,
  untilDay: UsageDay,
  timeZone: Schema.NonEmptyString,
});

export const AttributedUsageQueryRequest = Schema.Struct({
  window: Schema.optionalKey(AttributionCalendarWindow),
  botId: Schema.optionalKey(BotId),
  runId: Schema.optionalKey(RunId),
  attemptId: Schema.optionalKey(Schema.NullOr(WorkAttemptId)),
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
});
export type AttributedUsageQueryRequest = typeof AttributedUsageQueryRequest.Type;

export const AttributedUsageQueryResponse = Schema.Struct({
  sentByDay: Schema.optionalKey(
    Schema.Array(Schema.Struct({ day: UsageDay, count: NonNegativeInt })),
  ),
  window: Schema.optionalKey(AttributionCalendarWindow),
  mainMessageCounts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ botId: BotId, count: NonNegativeInt })),
  ),
  entries: Schema.Array(AttributedUsageEntry),
  buckets: Schema.Array(AttributedUsageBucket),
  rollup: AttributedUsageCounts,
});
export type AttributedUsageQueryResponse = typeof AttributedUsageQueryResponse.Type;
