import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId, RunId, ThreadId } from "@exodus/contracts";
import { BotId, ConversationId, WorkAttemptId } from "@exodus/contracts/exodus";

import {
  aggregateAttributedUsage,
  type AttributedUsageEntry,
} from "../../src/exodus/usageAttribution.ts";

const botId = BotId.make("bot:usage");
const providerInstanceId = ProviderInstanceId.make("pi-1");
const conversationId = ConversationId.make("conv:1");
const threadId = ThreadId.make("thread:1");
const attemptId = WorkAttemptId.make("attempt:1");

const mainEntry: AttributedUsageEntry = {
  botId,
  runId: RunId.make("run:main"),
  attemptId: null,
  providerInstanceId,
  conversationId,
  bindingKind: "bot_main",
  threadId,
  usageStatus: "complete",
  tokens: {
    inputTokens: 10,
    outputTokens: 5,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    reasoningTokens: 0,
  },
};

const workerEntry: AttributedUsageEntry = {
  ...mainEntry,
  runId: RunId.make("run:worker"),
  attemptId,
  bindingKind: "ephemeral_worker",
  threadId: ThreadId.make("thread:worker"),
};

describe("shared usage attribution", () => {
  it("treats explicit attemptId: undefined identically to omitting attemptId while keeping attemptId: null strict", () => {
    const records = [mainEntry, workerEntry];

    const omitted = aggregateAttributedUsage(records, {});
    const explicitUndefined = aggregateAttributedUsage(records, { attemptId: undefined });
    expect(explicitUndefined.botEntries).toEqual(omitted.botEntries);
    expect(explicitUndefined.rollup).toEqual(omitted.rollup);

    const directOnly = aggregateAttributedUsage(records, { attemptId: null });
    expect(directOnly.botEntries).toEqual([mainEntry]);

    const workerOnly = aggregateAttributedUsage(records, { attemptId });
    expect(workerOnly.botEntries).toEqual([workerEntry]);
  });
});
