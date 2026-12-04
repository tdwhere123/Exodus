import { GTProvider, initializeGT } from "gt-react";
import * as DateTime from "effect/DateTime";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import {
  BotId,
  ConversationId,
  RunId,
  ThreadId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { AttributedUsageQueryResponse } from "@exodus/contracts/execution";
import { UsageSettingsSection } from "~/domains/settings/UsageSettingsSection";
import {
  buildUsageExportCsv,
  buildUsageExportJson,
  mapUsageFromSummary,
  type UsageAttributionState,
} from "~/domains/settings/connected/usageProjection";
import { resolveUsageTotalsAndCompleteness } from "~/domains/settings/connected/personaProfileAdapter";
import {
  mapHostResourcePanel,
  shouldMountHostResourceLive,
} from "~/domains/settings/connected/diagnosticsProjection";
import { measuredSparklinePaths } from "~/domains/settings/sections/MeasuredSparkline";
import { UNKNOWN_METRIC } from "~/domains/settings/settingsTypes";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function renderEn(node: ReactNode): string {
  return renderToStaticMarkup(<GTProvider locale="en" translations={{ en: {} }}>{node}</GTProvider>);
}

const botId = BotId.make("bot-ada");
const providerInstanceId = ProviderInstanceId.make("pi-1");
const conversationId = ConversationId.make("conv-1");
const threadId = ThreadId.make("thread-1");
const attemptId = WorkAttemptId.make("attempt-1");

function entry(overrides: Partial<AttributedUsageQueryResponse["entries"][number]>) {
  return {
    botId,
    runId: RunId.make("run-main"),
    attemptId: null,
    providerInstanceId,
    conversationId,
    bindingKind: "bot_main" as const,
    threadId,
    usageStatus: "complete" as const,
    tokens: {
      inputTokens: 4,
      outputTokens: 6,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      reasoningTokens: 9,
    },
    ...overrides,
  };
}

function attribution(
  entries: AttributedUsageQueryResponse["entries"],
): UsageAttributionState {
  return {
    environmentId: "env-1",
    status: "ready",
    response: {
      entries,
      buckets: [],
      rollup: {
        knownTotals: null,
        knownRunCount: entries.length,
        partialRunCount: 0,
        unknownRunCount: 0,
        completeness: "complete",
      },
    },
  };
}

const names = new Map([[botId, "Ada"]]);

describe("usage attribution projection", () => {
  it("renders a Bot name and keeps unknown cost off zero", () => {
    const usage = mapUsageFromSummary({
      windowDays: 30,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
      attribution: attribution([entry({})]),
      botNames: names,
    });
    expect(usage.botAttributionAvailable).toBe(true);
    expect(usage.byBot[0]).toMatchObject({
      label: "Ada",
      tokens: 10,
      costUsd: null,
      records: 1,
      completeness: "complete",
    });
    expect(usage.byRun[0]?.label).toBe("run-main");
    expect(usage.byAttempt).toEqual([]);

    const html = renderEn(<UsageSettingsSection usage={usage} />);
    expect(html).toContain("Ada");
    expect(html).toContain("By Bot");
    expect(html).toContain("By run");
    expect(html).toContain(UNKNOWN_METRIC);
    expect(html).not.toContain("$0.00");

    const csv = buildUsageExportCsv(usage);
    expect(csv).toContain("bot,bot-ada,Ada,,10,unknown,1,complete");
    const json = JSON.parse(buildUsageExportJson(usage)) as {
      byBot: Array<{ costUsd: number | null; tokens: number | null }>;
    };
    expect(json.byBot[0]).toEqual(expect.objectContaining({ tokens: 10, costUsd: null }));
  });

  it("withholds partial and unknown token totals instead of showing zero", () => {
    const usage = mapUsageFromSummary({
      windowDays: 7,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
      attribution: attribution([
        entry({ usageStatus: "unavailable", tokens: null }),
        entry({
          runId: RunId.make("run-worker"),
          attemptId,
          bindingKind: "ephemeral_worker",
          threadId: ThreadId.make("thread-worker"),
          usageStatus: "partial",
          tokens: {
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            reasoningTokens: 0,
          },
        }),
      ]),
      botNames: names,
    });
    expect(usage.byBot[0]?.tokens).toBeNull();
    expect(usage.byBot[0]?.costUsd).toBeNull();
    expect(usage.byBot[0]?.records).toBeNull();
    expect(usage.byAttempt[0]).toMatchObject({
      label: attemptId,
      workerAttempt: true,
      tokens: null,
      costUsd: null,
    });
    const csv = buildUsageExportCsv(usage);
    expect(csv).toContain("unknown,unknown,unknown,partial");
    expect(csv).not.toMatch(/bot,[^,]+,[^,]+,,0,/);
  });

  it("keeps a measured zero and leaves an unpriced quota unknown", () => {
    const zero = mapUsageFromSummary({
      windowDays: 7,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
      attribution: attribution([
        entry({
          tokens: {
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            reasoningTokens: 0,
          },
        }),
      ]),
      botNames: names,
      providers: [
        {
          instanceId: ProviderInstanceId.make("pi-measured"),
          driver: ProviderDriverKind.make("pi"),
          displayName: "Pi",
          usageLimits: {
            checkedAt: "2026-12-04T00:00:00.000Z",
            windows: [
              {
                id: "session",
                kind: "session",
                label: "Session",
                usedPercent: 0,
              },
            ],
          },
        },
        {
          instanceId: ProviderInstanceId.make("pi-down"),
          driver: ProviderDriverKind.make("pi"),
          displayName: "Pi down",
          usageLimits: {
            checkedAt: "2026-12-04T00:00:00.000Z",
            windows: [],
            unavailable: { reason: "probeFailed", message: "probe failed" },
          },
        },
      ],
    });
    expect(zero.byBot[0]?.tokens).toBe(0);
    expect(zero.byBot[0]?.costUsd).toBeNull();
    expect(zero.providerQuotas[0]).toMatchObject({ status: "measured", usedPercent: 0 });
    expect(zero.providerQuotas[1]).toMatchObject({ status: "unavailable", usedPercent: null });
    const csv = buildUsageExportCsv(zero);
    expect(csv).toContain("bot,bot-ada,Ada,,0,unknown,1,complete");
    expect(csv).toContain("quota,pi-down,Pi down,probe failed,unknown,unknown,unknown,unavailable");
    expect(csv).not.toContain("quota,pi-down,Pi down,probe failed,unknown,unknown,0,unavailable");
  });
});

describe("host resource projection", () => {
  const startedAt = DateTime.makeUnsafe("2026-12-04T01:02:03.000Z");

  it("draws measured samples and leaves a missing host unknown", () => {
    expect(measuredSparklinePaths([null, null])).toEqual([]);
    expect(measuredSparklinePaths([0, null, 4])).toHaveLength(2);

    const missing = mapHostResourcePanel({
      telemetryHistory: {
        retainedSampleCount: 0,
        nativeStatus: "unavailable",
        buckets: [],
      },
      telemetryHistoryFailed: false,
      processHistory: null,
      processHistoryFailed: true,
      processSamples: null,
      processSamplesFailed: true,
      admissionStatus: "error",
      operations: [],
      notices: null,
      botNames: names,
      runBotIds: new Map(),
    });
    expect(missing.historyState).toBe("unknown");
    expect(missing.cpuSeries).toEqual([]);
    expect(missing.memorySeries).toEqual([]);
    expect(missing.queueState).toBe("unknown");
    expect(missing.botShareState).toBe("unknown");

    const measured = mapHostResourcePanel({
      telemetryHistory: {
        retainedSampleCount: 2,
        nativeStatus: "healthy",
        buckets: [
          { startedAt, avgCpuPercent: 0, maxRssBytes: 2048 },
          { startedAt, avgCpuPercent: 12.5, maxRssBytes: 4096 },
        ],
      },
      telemetryHistoryFailed: false,
      processHistory: null,
      processHistoryFailed: false,
      processSamples: [
        {
          pid: 42,
          startTimeMs: 10,
          command: "worker",
          cpuPercent: 0,
          rssBytes: 2048,
          depth: 1,
          signalable: true,
        },
      ],
      processSamplesFailed: false,
      admissionStatus: "ready",
      operations: [
        {
          operationId: "op-1",
          phase: "waiting",
          waitReason: "workspace_conflict",
          queuePosition: 0,
          runId: "run-main",
        },
      ],
      notices: [
        {
          noticeId: "n-oom",
          kind: "oom_confirmed",
          summary: "worker oom",
          occurredAt: startedAt,
        },
        {
          noticeId: "n-pressure",
          kind: "pressure_threshold",
          summary: "memory pressure",
          occurredAt: startedAt,
        },
        {
          noticeId: "n-conflict",
          kind: "workspace_conflict",
          summary: "workspace conflict",
          occurredAt: startedAt,
        },
      ],
      botNames: names,
      runBotIds: new Map([["run-main", botId]]),
    });
    expect(measured.historyState).toBe("ready");
    expect(measured.cpuSeries).toEqual([0, 12.5]);
    expect(measured.memorySeries).toEqual([2048, 4096]);
    expect(measured.processes[0]?.cpuPercent).toBe(0);
    expect(measured.queue[0]).toMatchObject({
      botLabel: "Ada",
      queuePosition: 0,
      waitReason: "workspace_conflict",
    });
    expect(measured.alerts.map((alert) => alert.kind)).toEqual([
      "oom",
      "pressure",
      "workspace_conflict",
    ]);
    expect(shouldMountHostResourceLive(false, "env-1")).toBe(false);
    expect(shouldMountHostResourceLive(true, null)).toBe(false);
    expect(shouldMountHostResourceLive(true, "env-1")).toBe(true);
  });
});
