import {
  buildUsageExportCsv,
  buildUsageExportJson,
} from "~/domains/settings/connected/controllers/usageExport";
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
import { UsageDay, type AttributedUsageQueryResponse } from "@exodus/contracts/execution";
import { AdmissionSettingsPanel } from "~/domains/environment/resources/AdmissionSettingsPanel";
import {
  admissionSettingsFromDraft,
  formatUtilizationRatioPercent,
  readDiskCapacity,
  readGpuCapacity,
} from "~/domains/environment/resources/hostCapacity";
import { DiagnosticsSettingsSection } from "~/domains/settings/sections/DiagnosticsSettingsSection";
import { UsageSettingsSection } from "~/domains/settings/UsageSettingsSection";
import { periodSetDraft } from "~/domains/settings/settingsTypes";
import {
  budgetStopReminders,
  commitCostCeiling,
  commitUsagePeriodBudgets,
  mapUsageFromSummary,
  providerQuotaScope,
  type UsageAttributionState,
} from "~/domains/settings/connected/usageProjection";
import {
  mapProfileFromProjection,
  resolveUsageTotalsAndCompleteness,
} from "~/domains/settings/connected/personaProfileAdapter";
import {
  mapDiagnosticsFromResources,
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
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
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

function attribution(entries: AttributedUsageQueryResponse["entries"]): UsageAttributionState {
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
  it("includes delegated work once per Bot day and uses only human messages for activity", () => {
    const day = UsageDay.make("2026-01-01");
    const state = attribution([
      entry({ day }),
      entry({ day, runId: RunId.make("worker"), bindingKind: "ephemeral_worker", attemptId }),
      entry({
        day: UsageDay.make("2026-01-03"),
        runId: RunId.make("unknown"),
        usageStatus: "unavailable",
        tokens: null,
      }),
    ]);
    const response = {
      ...state.response!,
      window: {
        sinceDay: day,
        untilDay: UsageDay.make("2026-01-07"),
        timeZone: "Asia/Taipei",
        activitySinceDay: UsageDay.make("2025-01-08"),
      },
      sentByDay: [{ day, count: 4 }],
    };
    const usage = mapUsageFromSummary({
      windowDays: 7,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
      usageSummary: null,
      attribution: { ...state, response },
    });
    expect(usage.botDetails?.get(botId)?.daily?.map((d) => d.tokens)).toEqual([
      20,
      0,
      null,
      0,
      0,
      0,
      0,
    ]);
    const { profile } = mapProfileFromProjection({
      activity: response,
      now: new Date("2025-12-31T16:01:00Z"),
    });
    expect(profile.activityDays).toHaveLength(365);
    expect(profile.activityDays.slice(-7).map((d) => d.count)).toEqual([4, 0, 0, 0, 0, 0, 0]);
    expect(profile.stats.currentStreakDays).toBe(1);
  });

  it("renders a Bot name and keeps unknown cost off zero", () => {
    const usage = mapUsageFromSummary({
      windowDays: 30,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
      attribution: attribution([entry({})]),
      botNames: names,
    });
    expect(usage.botAttributionAvailable).toBe(true);
    expect(usage.botDetails?.get(botId)?.channels).toMatchObject([{ id: "bot_main", tokens: 10 }]);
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

  it("exports total completeness separately from failed, pending, and valid empty attribution", () => {
    const base = mapUsageFromSummary({
      windowDays: 7,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
    });
    for (const state of ["unavailable", "loading", "idle", "ready"] as const) {
      const usage = {
        ...base,
        completeness: "complete" as const,
        totalTokens: 0,
        totalRecords: 0,
        attributionStatus: state,
        byBot: [],
        byRun: [],
        byAttempt: [],
      };
      const document = JSON.parse(buildUsageExportJson(usage));
      expect(document).toMatchObject({
        totalsCompleteness: "complete",
        attributionStatus: state,
        attributionCompleteness: state === "ready" ? "complete" : "unknown",
        completeness: state === "ready" ? "complete" : "partial",
      });
      const csv = buildUsageExportCsv(usage);
      expect(csv).toContain("totalsCompleteness,attributionStatus,attributionCompleteness");
      expect(csv).toContain(`,complete,${state},${state === "ready" ? "complete" : "unknown"}`);
      expect(csv).toContain("summary,");
    }
  });

  it("invalidates quota scope after changing Host, account, or refreshing the same Pi instance", () => {
    const provider = {
      instanceId: ProviderInstanceId.make("pi"),
      enabled: true,
      auth: { status: "authenticated", profileId: "a" },
      checkedAt: "2026-12-13T10:31:00.000Z",
      subProviders: [{ name: "openrouter" }],
    } as const;
    const previous = providerQuotaScope("host-a", [provider]);
    expect(providerQuotaScope("host-b", [provider])).not.toEqual(previous);
    expect(
      providerQuotaScope("host-a", [{ ...provider, auth: { ...provider.auth, profileId: "b" } }]),
    ).not.toEqual(previous);
    expect(
      providerQuotaScope("host-a", [{ ...provider, checkedAt: "2026-12-13T10:32:00.000Z" }]),
    ).not.toEqual(previous);
    expect(providerQuotaScope("host-a", [{ ...provider, enabled: false }])).not.toEqual(previous);
    expect(providerQuotaScope(null, [provider])).not.toEqual(previous);
  });

  it("isolates explicit quota measurements by instance and backend, and drops them on recheck or failure", () => {
    const instanceId = ProviderInstanceId.make("pi");
    const other = ProviderInstanceId.make("pi-two");
    const checkedAt = "2026-12-13T10:30:00.000Z";
    const base = {
      windowDays: 7,
      usageSummary: null,
      usageResolution: resolveUsageTotalsAndCompleteness({}),
      providers: [
        {
          instanceId,
          driver: ProviderDriverKind.make("pi"),
          subProviders: [{ name: "minimax" }, { name: "other" }],
        },
        {
          instanceId: other,
          driver: ProviderDriverKind.make("pi"),
          subProviders: [{ name: "minimax" }],
        },
      ],
    } as const;
    const measured = mapUsageFromSummary({
      ...base,
      quotaProbe: {
        status: "ready",
        rows: [
          {
            instanceId: other,
            providerId: "minimax",
            limits: { checkedAt, windows: [], zeroSpendCap: true },
          },
          {
            instanceId,
            providerId: "other",
            limits: { checkedAt, windows: [], unavailable: { reason: "unsupported" } },
          },
          {
            instanceId,
            providerId: "minimax",
            limits: {
              checkedAt,
              windows: [
                {
                  id: "five",
                  label: "5h",
                  kind: "session",
                  modelIds: ["minimax/M3"],
                  usedPercent: 100,
                },
              ],
            },
          },
          {
            instanceId,
            providerId: "removed",
            limits: { checkedAt, windows: [], noSpendCap: true },
          },
        ],
      },
    });
    expect(measured.providerQuotas.map((q) => q.status)).toEqual([
      "measured",
      "unsupported",
      "zero-cap",
    ]);
    expect(measured.providerQuotas[0]).toMatchObject({
      label: "MiniMax (Global) · 5h",
      modelIds: ["minimax/M3"],
      usedPercent: 100,
    });
    expect(measured.providerQuotas.every((q) => q.checkedAt === checkedAt)).toBe(true);
    const money = mapUsageFromSummary({
      ...base,
      quotaProbe: {
        status: "ready",
        rows: [
          {
            instanceId,
            providerId: "other",
            limits: { checkedAt, windows: [], balances: [{ amount: 1234.56, currency: "USD" }] },
          },
        ],
      },
    });
    expect(money.providerQuotas[1]).toMatchObject({
      balance: { amount: 1234.56, currency: "USD" },
      usedPercent: null,
      status: "measured",
    });
    expect(buildUsageExportJson(money)).not.toContain("1234.56");
    expect(buildUsageExportCsv(money)).not.toContain("1234.56");
    expect(mapUsageFromSummary(base).providerQuotas[0]?.status).toBe("not-queried");
    const pending = mapUsageFromSummary({ ...base, quotaProbe: { status: "checking" } });
    expect(pending.checkingProviderQuotas).toBe(true);
    expect(pending.providerQuotas.every((q) => q.usedPercent === null)).toBe(true);
    const failed = mapUsageFromSummary({ ...base, quotaProbe: { status: "failed" } });
    expect(
      failed.providerQuotas.every((q) => q.status === "unavailable" && q.usedPercent === null),
    ).toBe(true);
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
                resetsAt: "2026-12-05T00:00:00.000Z",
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
    expect(zero.providerQuotas[0]).toMatchObject({
      status: "measured",
      usedPercent: 0,
      resetsAt: "2026-12-05T00:00:00.000Z",
      checkedAt: "2026-12-04T00:00:00.000Z",
    });
    expect(zero.providerQuotas[1]).toMatchObject({ status: "unavailable", usedPercent: null });
    const csv = buildUsageExportCsv(zero);
    expect(csv).toContain("bot,bot-ada,Ada,,0,unknown,1,complete");
    expect(csv).toContain("quota,pi-down,Pi down,probe failed,unknown,unknown,unknown,unavailable");
    expect(csv).not.toContain("quota,pi-down,Pi down,probe failed,unknown,unknown,0,unavailable");
  });
});

describe("host resource projection", () => {
  const after = (ms: number) => DateTime.makeUnsafe(Date.parse("2026-12-04T01:02:03.000Z") + ms);
  const startedAt = after(0);
  const range = { readAt: after(120_000), windowMs: 900_000, bucketMs: 30_000 };

  it("keeps unmeasured buckets as gaps and retains a measured zero", () => {
    const base = {
      telemetryHistoryFailed: false,
      processHistory: null,
      processHistoryFailed: false,
      processSamples: null,
      processSamplesFailed: false,
      admissionStatus: "ready" as const,
      operations: [],
      notices: [],
      botNames: names,
      runBotIds: new Map(),
    };
    const hole = {
      startedAt,
      endedAt: after(30_000),
      sampleCount: 0,
      avgCpuPercent: 0,
      maxRssBytes: 0,
    };
    const measuredZero = {
      ...hole,
      startedAt: after(30_000),
      endedAt: after(60_000),
      sampleCount: 1,
      maxRssBytes: 42,
    };
    const history = {
      ...range,
      retainedSampleCount: 1,
      nativeStatus: "healthy",
      buckets: [hole, measuredZero, { ...hole, startedAt: after(60_000), endedAt: after(90_000) }],
    };
    const model = mapHostResourcePanel({ ...base, telemetryHistory: history });
    expect(model.historyState).toBe("ready");
    expect(model.cpuSeries).toEqual([null, 0, null]);
    expect(model.rssHistory?.buckets.map((b) => b.bytes)).toEqual([null, 42, null]);
    expect(measuredSparklinePaths([null, 0])).toEqual(["M98.80,30.00 L100.00,30.00"]);
    expect(
      mapHostResourcePanel({
        ...base,
        telemetryHistory: { ...history, retainedSampleCount: 0, buckets: [hole] },
      }).historyState,
    ).toBe("empty");
    expect(
      mapHostResourcePanel({
        ...base,
        telemetryHistory: {
          ...history,
          retainedSampleCount: 0,
          nativeStatus: "unavailable",
          buckets: [hole],
        },
      }).historyState,
    ).toBe("unknown");
  });

  it("does not combine narrower backend buckets with tracked process history", () => {
    const base = {
      telemetryHistoryFailed: false,
      processHistoryFailed: false,
      processSamples: null,
      processSamplesFailed: false,
      admissionStatus: "ready" as const,
      operations: [],
      notices: [],
      botNames: names,
      runBotIds: new Map(),
    };
    const history = (sampleCount: number, value: number) => ({
      ...range,
      retainedSampleCount: sampleCount,
      nativeStatus: "healthy",
      buckets: [
        {
          startedAt,
          endedAt: after(30_000),
          sampleCount,
          avgCpuPercent: value,
          maxRssBytes: value,
        },
      ],
    });
    const tracked = mapHostResourcePanel({
      ...base,
      telemetryHistory: history(1, 60),
      processHistory: history(1, 10),
    });
    const fallback = mapHostResourcePanel({
      ...base,
      telemetryHistory: history(0, 0),
      processHistory: history(1, 10),
    });
    expect(tracked).toMatchObject({ historySource: "tracked-processes", cpuSeries: [60] });
    expect(fallback).toMatchObject({ historySource: "backend-processes", cpuSeries: [10] });
    expect(tracked.botShareState).toBe("unknown");
    expect(fallback.botShareState).toBe("unknown");
  });

  it("shows root samples only for named Bots and does not infer metrics from usage", () => {
    const base = {
      telemetryHistory: null,
      telemetryHistoryFailed: false,
      processHistory: null,
      processHistoryFailed: false,
      processSamples: null,
      processSamplesFailed: true,
      admissionStatus: "ready" as const,
      operations: [],
      notices: [],
      botNames: names,
      runBotIds: new Map([["run-main", botId]]),
    };
    const unlisted = { botId: "missing-name", pid: 44, cpuPercent: 12, rssBytes: 1000 };
    const known = { botId, pid: 41, cpuPercent: null, rssBytes: 0 };
    expect(mapHostResourcePanel({ ...base, localPiRoots: [unlisted, known] })).toMatchObject({
      botShareState: "local-roots",
      localPiRoots: [{ botLabel: "Ada", pid: 41, cpuPercent: null, rssBytes: 0 }],
    });
    expect(mapHostResourcePanel({ ...base, localPiRoots: [unlisted] }).botShareState).toBe(
      "unknown",
    );
    expect(mapHostResourcePanel(base).botShareState).toBe("unknown");
  });

  it("draws measured samples and leaves a missing host unknown", () => {
    expect(measuredSparklinePaths([null, null])).toEqual([]);
    expect(measuredSparklinePaths([0, null, 4])).toHaveLength(2);

    const missing = mapHostResourcePanel({
      telemetryHistory: {
        readAt: startedAt,
        windowMs: 900_000,
        bucketMs: 30_000,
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
    expect(missing.rssHistory).toBeNull();
    expect(missing.queueState).toBe("unknown");
    expect(missing.botShareState).toBe("unknown");

    const measured = mapHostResourcePanel({
      telemetryHistory: {
        readAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 120_000),
        windowMs: 900_000,
        bucketMs: 30_000,
        retainedSampleCount: 2,
        nativeStatus: "healthy",
        buckets: [
          {
            startedAt,
            endedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 30_000),
            sampleCount: 1,
            avgCpuPercent: 0,
            maxRssBytes: 0,
          },
          {
            startedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 30_000),
            endedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 60_000),
            avgCpuPercent: 0,
            maxRssBytes: 0,
          },
          {
            startedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 60_000),
            endedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 90_000),
            sampleCount: 0,
            avgCpuPercent: 0,
            maxRssBytes: 0,
          },
          {
            startedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 90_000),
            endedAt: DateTime.makeUnsafe(DateTime.toEpochMillis(startedAt) + 120_000),
            avgCpuPercent: 12.5,
            maxRssBytes: 4096,
          },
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
    expect(measured.cpuSeries).toEqual([0, null, null, 12.5]);
    expect(measured.rssHistory?.buckets.map((b) => b.bytes)).toEqual([0, null, null, 4096]);
    expect(measured.rssHistory?.buckets.at(-1)).toMatchObject({
      startMs: DateTime.toEpochMillis(startedAt) + 90_000,
      endMs: DateTime.toEpochMillis(startedAt) + 120_000,
    });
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

  it("formats normalized host CPU utilization ratios as percentages across Diagnostics UI and summary copy", () => {
    expect(formatUtilizationRatioPercent(0.5)).toBe("50.0");
    expect(formatUtilizationRatioPercent(0.5, 0)).toBe("50");
    expect(formatUtilizationRatioPercent(0)).toBe("0.0");
    expect(formatUtilizationRatioPercent(null)).toBeNull();

    const diagnostics = mapDiagnosticsFromResources({
      physicalResource: {
        admission: { status: "idle", state: null, error: null },
        telemetry: { status: "idle", state: null, error: null },
        hostResources: {
          status: "ready",
          error: null,
          state: {
            epoch: "epoch-diag",
            revision: 1,
            sampledAt: 1_700_000_000_000,
            freshness: { status: "fresh", maxStalenessMs: 6_000 },
            measurementScope: {
              containment: "host_only",
              cgroupPath: null,
              memoryDomain: "host_mem_available",
            },
            provenance: {
              cpuUtilization: "os_sysinfo",
              cpuCount: "os_sysinfo",
              availableMemoryBytes: "proc_meminfo",
              totalMemoryBytes: "proc_meminfo",
              cgroupHeadroom: "unknown",
            },
            cpuUtilization: 0.5,
            cpuCount: 8,
            availableMemoryBytes: 4 * 1024 ** 3,
            totalMemoryBytes: 16 * 1024 ** 3,
            limitingHeadroomBytes: 4 * 1024 ** 3,
            swapFreeBytes: null,
            cpuQuotaPercent: null,
          },
        },
        waitSummary: {
          status: "healthy",
          containment: "host_only",
          memoryDomain: "host_mem_available",
          freshnessStatus: "fresh",
          availableBytes: 4 * 1024 ** 3,
          totalBytes: 16 * 1024 ** 3,
          limitingHeadroomBytes: 4 * 1024 ** 3,
          cpuUtilization: 0.5,
          cpuQuotaPercent: null,
          trackedProcessCount: 0,
        },
      },
    });

    const html = renderEn(<DiagnosticsSettingsSection diagnostics={diagnostics} />);
    expect(html).toContain("50.0% (8 cores)");
    expect(html).not.toContain("0.5% (8 cores)");
    expect(diagnostics.diagnosticsSummaryText).toContain("Host CPU utilization: 50.0% (8 cores)");
    expect(diagnostics.diagnosticsSummaryText).not.toContain("0.5% (8 cores)");
  });
});

describe("usage budgets and host capacity", () => {
  const periods = periodSetDraft(null);

  it("accepts a real zero ceiling and rejects a blank-looking invalid cost", () => {
    const saved = commitUsagePeriodBudgets({
      global: {
        ...periods,
        day: { maxCostUnits: "0", maxTokens: "", enforcement: "hard" },
      },
      bots: [
        {
          botId,
          periods: { ...periods, week: { maxCostUnits: "", maxTokens: "0", enforcement: "soft" } },
        },
      ],
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.global.day).toEqual({
      maxCostUnits: 0,
      maxTokens: null,
      enforcement: "hard",
    });
    expect(saved.value.byBot[botId]?.week).toEqual({
      maxCostUnits: null,
      maxTokens: 0,
      enforcement: "soft",
    });
    expect(commitCostCeiling("")).toEqual({ ok: true, value: null });
    expect(commitCostCeiling("1e2").ok).toBe(false);
    expect(
      commitUsagePeriodBudgets({
        global: { ...periods, day: { maxCostUnits: "-1", maxTokens: "1.5", enforcement: "soft" } },
        bots: [],
      }).ok,
    ).toBe(false);
  });

  it("shows a server budget stop without turning unknown cost into zero", () => {
    const reminders = budgetStopReminders([
      {
        id: "stop-unknown",
        status: "suppressed_quota",
        reason: "Recorded usage has an unknown cost, so the limit cannot be confirmed",
        updatedAt: "2026-12-05T00:00:00.000Z",
        grantId: "grant-1",
      },
      {
        id: "stop-spent",
        status: "suppressed_quota",
        reason: "The configured cost limit is exhausted",
        updatedAt: "2026-12-05T01:00:00.000Z",
        grantId: null,
      },
      {
        id: "cadence",
        status: "suppressed_quota",
        reason: "The Automation cadence or run quota is exhausted",
        updatedAt: "2026-12-05T02:00:00.000Z",
        grantId: null,
      },
    ]);
    expect(reminders.map((reminder) => reminder.id)).toEqual(["stop-spent", "stop-unknown"]);
    expect(reminders.every((reminder) => reminder.measured === null)).toBe(true);
    expect(reminders[1]).toMatchObject({ kind: "unknown", ceiling: null });
    const html = renderEn(
      <UsageSettingsSection
        usage={{
          ...mapUsageFromSummary({
            windowDays: 30,
            usageSummary: null,
            usageResolution: resolveUsageTotalsAndCompleteness({}),
          }),
          budgets: {
            savedKey: "budgets",
            global: periods,
            bots: [],
            automations: [],
            reminders,
            canSave: false,
          },
        }}
      />,
    );
    const reminder = html.slice(html.indexOf('data-slot="usage-budget-reminder"'));
    expect(reminder).toContain('data-spent="unknown"');
    expect(reminder).toContain("unknown cost");
    expect(reminder).not.toContain("$0.00");
    expect(reminder).not.toContain(">0<");
  });

  it("keeps an unmeasured GPU unknown and a measured empty disk at zero bytes", () => {
    expect(readGpuCapacity({ gpuProvenance: "unknown", gpuAvailableBytes: 0 })).toEqual({
      state: "unknown",
    });
    expect(readGpuCapacity({ gpuProvenance: "nvidia_smi", gpuAvailableBytes: null })).toEqual({
      state: "unknown",
    });
    expect(readGpuCapacity({ gpuProvenance: "nvidia_smi", gpuAvailableBytes: 0 })).toEqual({
      state: "measured",
      bytes: 0,
    });
    expect(readDiskCapacity({ diskProvenance: "statfs", diskAvailableBytes: 0 })).toEqual({
      state: "measured",
      bytes: 0,
    });
    expect(readDiskCapacity(null)).toEqual({ state: "unknown" });

    expect(
      admissionSettingsFromDraft({
        safetyWatermarkMiB: "255",
        maxConcurrentHeavy: "1",
        maxQueue: "32",
        heavyMemoryEstimateMiB: "1024",
        linuxOperationLimitMiB: "1024",
      }).ok,
    ).toBe(false);
    const base = {
      safetyWatermarkMiB: "2048",
      maxConcurrentHeavy: "1",
      maxQueue: "32",
      heavyMemoryEstimateMiB: "1024",
      linuxOperationLimitMiB: "1024",
    };
    expect(
      admissionSettingsFromDraft({ ...base, maxConcurrentHeavy: "0", maxQueue: "65" }).ok,
    ).toBe(false);
    for (const field of ["heavyMemoryEstimateMiB", "linuxOperationLimitMiB"] as const) {
      for (const value of ["", "255", "65537", "256.5", "1e3", "-1"]) {
        expect(admissionSettingsFromDraft({ ...base, [field]: value })).toEqual({
          ok: false,
          fields: [field],
        });
      }
    }
    expect(
      admissionSettingsFromDraft({
        ...base,
        safetyWatermarkMiB: "256",
        maxQueue: "64",
        heavyMemoryEstimateMiB: "256",
        linuxOperationLimitMiB: "65536",
      }),
    ).toEqual({
      ok: true,
      value: {
        safetyWatermarkBytes: 256 * 1024 * 1024,
        maxConcurrentHeavy: 1,
        maxQueue: 64,
        heavyMemoryEstimateBytes: 256 * 1024 * 1024,
        linuxOperationLimitBytes: 65536 * 1024 * 1024,
      },
    });

    const html = renderEn(
      <AdmissionSettingsPanel
        savedKey="admission"
        disk={{ state: "measured", bytes: 0 }}
        gpu={{ state: "unknown" }}
        safetyWatermarkMiB="2048"
        heavyMemoryEstimateMiB="1024"
        linuxOperationLimitMiB="1024"
        maxConcurrentHeavy="1"
        maxQueue="32"
        savedWatermarkBytes={2 * 1024 * 1024 * 1024}
        canSave={false}
      />,
    );
    expect(html).toContain('data-slot="host-gpu-available" data-capacity="unknown"');
    expect(html).toContain("Not detected");
    expect(html).toContain('data-slot="host-disk-available" data-capacity="measured"');
    const gpu = html.match(/data-slot="host-gpu-available"[\s\S]*?<\/span>/u)?.[0] ?? "";
    const disk = html.match(/data-slot="host-disk-available"[\s\S]*?<\/span>/u)?.[0] ?? "";
    expect(gpu).toContain("Not detected");
    expect(gpu).not.toContain("0 B");
    expect(disk).toContain("0 B");
  });
});
