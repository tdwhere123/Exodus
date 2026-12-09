import { describe, expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  BotId,
  ConversationId,
  ObservationSubscriptionId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { TurnTokenUsage } from "@exodus/contracts/execution";

import {
  aggregateAttributedUsage,
  buildUsageProjectionState,
  deriveRunUsageFromTurns,
  emptyUsageProjectionState,
  isBotAttributedUsageEntry,
  selectAttemptUsageSummary,
  selectAttributedUsageFromState,
  selectBotlessObservationEntries,
  selectBotUsageSummary,
  selectProviderInstanceUsageSummary,
  selectRunUsageSummary,
  summarizeUsageEntries,
  upsertUsageAttributionRecords,
  type BotAttributedUsageEntry,
  type BotlessObservationUsageEntry,
} from "../../../src/execution/usage/selectors.ts";

const botAlpha = BotId.make("bot:alpha");
const botBeta = BotId.make("bot:beta");
const piPrimary = ProviderInstanceId.make("pi-primary");
const piSecondary = ProviderInstanceId.make("pi-secondary");
const convMain = ConversationId.make("conversation:main");
const convRoom = ConversationId.make("conversation:room");
const convWorker = ConversationId.make("conversation:worker");
const threadMain = ThreadId.make("thread:main");
const threadRoom = ThreadId.make("thread:room");
const threadWorker = ThreadId.make("thread:worker");
const attemptWorker = WorkAttemptId.make("attempt:worker-1");
const runMain = RunId.make("run:main");
const runRoom = RunId.make("run:room");
const runWorker = RunId.make("run:worker");
const runUnknown = RunId.make("run:unknown");
const runPartial = RunId.make("run:partial");
const runZero = RunId.make("run:zero");

const mainEntry: BotAttributedUsageEntry = {
  botId: botAlpha,
  runId: runMain,
  attemptId: null,
  providerInstanceId: piPrimary,
  conversationId: convMain,
  bindingKind: "bot_main",
  threadId: threadMain,
  usageStatus: "complete",
  tokens: {
    inputTokens: 120,
    outputTokens: 30,
    cachedInputTokens: 10,
    cacheCreationTokens: 5,
    reasoningTokens: 7,
  },
};

const roomEntry: BotAttributedUsageEntry = {
  botId: botBeta,
  runId: runRoom,
  attemptId: null,
  providerInstanceId: piSecondary,
  conversationId: convRoom,
  bindingKind: "room_member",
  threadId: threadRoom,
  usageStatus: "complete",
  tokens: {
    inputTokens: 50,
    outputTokens: 12,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
  },
};

const workerEntry: BotAttributedUsageEntry = {
  botId: botAlpha,
  runId: runWorker,
  attemptId: attemptWorker,
  providerInstanceId: piSecondary,
  conversationId: convWorker,
  bindingKind: "ephemeral_worker",
  threadId: threadWorker,
  usageStatus: "complete",
  tokens: {
    inputTokens: 40,
    outputTokens: 15,
    cachedInputTokens: 2,
    cacheCreationTokens: 0,
    reasoningTokens: 3,
  },
};

const botlessSync: BotlessObservationUsageEntry = {
  attributionKind: "botless_observation",
  botId: null,
  runId: null,
  attemptId: null,
  providerInstanceId: null,
  subscriptionId: ObservationSubscriptionId.make("sub:schedule"),
  stepCount: 4,
};

const deterministicStep: BotlessObservationUsageEntry = {
  attributionKind: "deterministic_step",
  botId: null,
  runId: null,
  attemptId: null,
  providerInstanceId: null,
  workflowName: "sync-pr-status",
  stepCount: 2,
};

describe("client-runtime 4D usage attribution selectors", () => {
  it("aggregates across all 4 dimensions (botId, runId, attemptId, providerInstanceId) cleanly", () => {
    const records = [mainEntry, roomEntry, workerEntry, botlessSync, deterministicStep];
    const projection = aggregateAttributedUsage(records);

    expect(projection.botEntries).toEqual([mainEntry, roomEntry, workerEntry]);
    expect(projection.botlessEntries).toEqual([botlessSync, deterministicStep]);
    expect(projection.botlessObservationCount).toBe(4);
    expect(projection.deterministicStepCount).toBe(2);
    expect(projection.buckets).toHaveLength(3);
    expect(projection.byBot).toHaveLength(2);
    expect(projection.byProviderInstance).toHaveLength(2);
    expect(projection.byAttempt).toEqual([
      {
        botId: botAlpha,
        attemptId: attemptWorker,
        knownTotals: workerEntry.tokens,
        exactTotals: workerEntry.tokens,
        knownRunCount: 1,
        partialRunCount: 0,
        unknownRunCount: 0,
        totalRunCount: 1,
        completeness: "complete",
        hasUnknownUsage: false,
      },
    ]);

    expect(projection.rollup).toEqual({
      knownTotals: {
        inputTokens: 210,
        outputTokens: 57,
        cachedInputTokens: 12,
        cacheCreationTokens: 5,
        reasoningTokens: 10,
      },
      exactTotals: {
        inputTokens: 210,
        outputTokens: 57,
        cachedInputTokens: 12,
        cacheCreationTokens: 5,
        reasoningTokens: 10,
      },
      knownRunCount: 3,
      partialRunCount: 0,
      unknownRunCount: 0,
      totalRunCount: 3,
      completeness: "complete",
      hasUnknownUsage: false,
    });

    expect(selectBotUsageSummary(records, botAlpha)).toMatchObject({
      knownRunCount: 2,
      completeness: "complete",
      exactTotals: { inputTokens: 160, outputTokens: 45 },
    });
    expect(selectRunUsageSummary(records, runRoom)).toMatchObject({
      knownRunCount: 1,
      exactTotals: roomEntry.tokens,
    });
    expect(selectAttemptUsageSummary(records, attemptWorker)).toMatchObject({
      knownRunCount: 1,
      exactTotals: workerEntry.tokens,
    });
    expect(selectProviderInstanceUsageSummary(records, piSecondary)).toMatchObject({
      knownRunCount: 2,
      exactTotals: { inputTokens: 90, outputTokens: 27 },
    });
    expect(selectBotlessObservationEntries(records, { botId: botAlpha })).toEqual([]);
    expect(selectBotlessObservationEntries(records, { botId: null })).toEqual([
      botlessSync,
      deterministicStep,
    ]);
  });

  it("never coerces unknown usage to 0 while keeping genuine reported 0 tokens complete", () => {
    const unknownEntry: BotAttributedUsageEntry = {
      ...mainEntry,
      runId: runUnknown,
      usageStatus: "unavailable",
      tokens: null,
    };
    const partialEntry: BotAttributedUsageEntry = {
      ...mainEntry,
      runId: runPartial,
      usageStatus: "partial",
      tokens: {
        inputTokens: 25,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
    };
    const reportedZeroEntry: BotAttributedUsageEntry = {
      ...mainEntry,
      runId: runZero,
      usageStatus: "complete",
      tokens: {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
    };

    const unknownOnly = summarizeUsageEntries([unknownEntry]);
    expect(unknownOnly).toEqual({
      knownTotals: null,
      exactTotals: null,
      knownRunCount: 0,
      partialRunCount: 0,
      unknownRunCount: 1,
      totalRunCount: 1,
      completeness: "unknown",
      hasUnknownUsage: true,
    });

    const reportedZero = summarizeUsageEntries([reportedZeroEntry]);
    expect(reportedZero).toEqual({
      knownTotals: {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
      exactTotals: {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
      knownRunCount: 1,
      partialRunCount: 0,
      unknownRunCount: 0,
      totalRunCount: 1,
      completeness: "complete",
      hasUnknownUsage: false,
    });

    const mixed = aggregateAttributedUsage([mainEntry, partialEntry, unknownEntry]);
    expect(mixed.rollup).toEqual({
      knownTotals: {
        inputTokens: 145,
        outputTokens: 30,
        cachedInputTokens: 10,
        cacheCreationTokens: 5,
        reasoningTokens: 7,
      },
      exactTotals: null,
      knownRunCount: 2,
      partialRunCount: 1,
      unknownRunCount: 1,
      totalRunCount: 3,
      completeness: "partial",
      hasUnknownUsage: true,
    });
    expect(mixed.buckets.find((bucket) => bucket.runId === runUnknown)).toMatchObject({
      completeness: "unknown",
      knownTotals: null,
      exactTotals: null,
      unknownRunCount: 1,
    });
  });

  it("keeps pure botless observations and deterministic steps separate without fabricating Bot usage", () => {
    const botlessOnly = [botlessSync, deterministicStep];
    const projection = aggregateAttributedUsage(botlessOnly);

    expect(isBotAttributedUsageEntry(botlessSync)).toBe(false);
    expect(isBotAttributedUsageEntry(mainEntry)).toBe(true);
    expect(projection.botEntries).toEqual([]);
    expect(projection.buckets).toEqual([]);
    expect(projection.byBot).toEqual([]);
    expect(projection.byProviderInstance).toEqual([]);
    expect(projection.byAttempt).toEqual([]);
    expect(projection.botlessObservationCount).toBe(4);
    expect(projection.deterministicStepCount).toBe(2);
    expect(projection.rollup).toMatchObject({
      knownRunCount: 0,
      partialRunCount: 0,
      unknownRunCount: 0,
      totalRunCount: 0,
      completeness: "complete",
      hasUnknownUsage: false,
    });

    const state = upsertUsageAttributionRecords(buildUsageProjectionState([botlessSync]), [
      deterministicStep,
      mainEntry,
    ]);
    expect(Object.keys(state.botEntries)).toHaveLength(1);
    expect(Object.keys(state.botlessEntries)).toHaveLength(2);
    expect(selectAttributedUsageFromState(emptyUsageProjectionState).botEntries).toEqual([]);
    expect(selectAttributedUsageFromState(state, { attemptId: null })).toMatchObject({
      botEntries: [mainEntry],
      botlessObservationCount: 4,
      deterministicStepCount: 2,
    });
  });

  it("derives run usage from turns consistently with server tri-state semantics", () => {
    const completeTurn: TurnTokenUsage = {
      usageScope: "main_agent",
      hasSubagents: false,
      usageStatus: "complete",
      inputTokens: 12,
      outputTokens: 8,
    };
    const partialTurn: TurnTokenUsage = {
      usageScope: "main_agent",
      hasSubagents: false,
      usageStatus: "partial",
      inputTokens: 5,
    };
    const unavailableTurn: TurnTokenUsage = {
      usageScope: "main_agent",
      hasSubagents: false,
      usageStatus: "unavailable",
    };

    expect(deriveRunUsageFromTurns([])).toEqual({ usageStatus: "unavailable", tokens: null });
    expect(deriveRunUsageFromTurns([completeTurn, unavailableTurn])).toEqual({
      usageStatus: "unavailable",
      tokens: null,
    });
    expect(deriveRunUsageFromTurns([completeTurn, partialTurn])).toEqual({
      usageStatus: "partial",
      tokens: {
        inputTokens: 17,
        outputTokens: 8,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
    });
    expect(deriveRunUsageFromTurns([completeTurn])).toEqual({
      usageStatus: "complete",
      tokens: {
        inputTokens: 12,
        outputTokens: 8,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        reasoningTokens: 0,
      },
    });
  });
});
