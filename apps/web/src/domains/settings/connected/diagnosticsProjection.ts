import type {
  DatabaseStorageStatus,
  ResourceTelemetrySnapshot,
  ServerConfig,
  ServerProcessDiagnosticsResult,
  ServerProvider,
  StorageCleanupReport,
} from "@exodus/contracts/host";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import {
  readDiskCapacity,
  readGpuCapacity,
  type CapacityReading,
} from "~/domains/environment/resources/hostCapacity";
import type { ExodusPhysicalResourceState } from "~/environments/exodus";
import { APP_DISPLAY_NAME, APP_VERSION } from "~/host/branding";
import { m, type MessageResolver } from "~/i18n/messages";
import { formatBytes } from "~/ui/formatBytes";
import { UNKNOWN_METRIC, type DiagnosticsSettingsData } from "../settingsTypes";
import type { UsageProjectionResult } from "./personaProfileAdapter";

type StorageMetricRow = NonNullable<DiagnosticsSettingsData["extraMetrics"]>[number];

export interface MapDiagnosticsInput {
  readonly physicalResource?: ExodusPhysicalResourceState | null | undefined;
  readonly serverConfig?: Pick<ServerConfig, "environment" | "observability"> | null | undefined;
  readonly serverProviders?: ReadonlyArray<ServerProvider> | null | undefined;
  readonly databaseStorage?: DatabaseStorageStatus | null | undefined;
  readonly storageCleanupReport?: StorageCleanupReport | null | undefined;
  readonly usage?: UsageProjectionResult | null | undefined;
  readonly sqlitePath?: string | null | undefined;
  readonly appDisplayName?: string | undefined;
  readonly appVersion?: string | undefined;
  readonly thirdPartyLicenseCount?: number | null | undefined;
  readonly translate?: MessageResolver | undefined;
}

const ALERT_KINDS: Record<string, HostAlertRow["kind"]> = {
  oom_confirmed: "oom",
  pressure_threshold: "pressure",
  workspace_conflict: "workspace_conflict",
};
const readStr = (v: unknown, key: string) => {
  const c = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined;
  return typeof c === "string" && c.trim().length > 0 ? c.trim() : null;
};
const metricRow = (
  id: string,
  label: string,
  sizeLabel: string,
  detail?: string,
): StorageMetricRow => ({ id, label, sizeLabel, ...(detail ? { detail } : {}) });

const readNum = (obj: Record<string, unknown>, ...keys: string[]) =>
  keys.map((k) => obj[k]).find((v): v is number => typeof v === "number") ?? null;

function readEventLoopStallSummary(
  telemetry: ResourceTelemetrySnapshot,
  tr: MessageResolver,
): StorageMetricRow | null {
  const rec = telemetry as unknown as Record<string, unknown>;
  const stalls = rec.eventLoopStalls ?? rec.eventLoop;
  const lbl = tr(msg("Event-loop stalls"));
  if (stalls && typeof stalls === "object" && !Array.isArray(stalls)) {
    const o = stalls as Record<string, unknown>;
    const [count, maxMs] = [
      readNum(o, "count", "stallCount"),
      readNum(o, "maxDurationMs", "maxMs"),
    ];
    if (count !== null)
      return metricRow(
        "host-event-loop-stalls",
        lbl,
        String(count),
        maxMs !== null
          ? tr(msg("Max stall: {ms} ms", { ms: String(Math.round(maxMs)) }))
          : undefined,
      );
  }
  const direct = rec.eventLoopStallCount;
  return typeof direct === "number" && Number.isFinite(direct)
    ? metricRow("host-event-loop-stalls", lbl, String(direct))
    : null;
}

const capMetric = (
  id: string,
  label: string,
  r: CapacityReading,
  source: string,
  tr: MessageResolver,
) =>
  r.state === "unknown"
    ? metricRow(id, label, tr(msg("Not detected")), tr(msg("No measurement. This is not zero.")))
    : metricRow(id, label, formatBytes(r.bytes), tr(msg("Measured by {source}.", { source })));

function buildHostResourceMetrics(
  physical: ExodusPhysicalResourceState,
  tr: MessageResolver,
): StorageMetricRow[] {
  const {
    waitSummary: w,
    hostResources: { state: h },
    telemetry: { state: t },
  } = physical;
  const rows: StorageMetricRow[] = [
    metricRow(
      "host-resources-pressure",
      tr(msg("Host resource status")),
      w.status,
      tr(
        msg("{domain} ({containment}), freshness: {freshness}", {
          domain: w.memoryDomain,
          containment: w.containment,
          freshness: w.freshnessStatus,
        }),
      ),
    ),
  ];
  if (h) {
    const headroom = h.limitingHeadroomBytes ?? w.limitingHeadroomBytes;
    rows.push(
      metricRow(
        "host-memory-headroom",
        tr(msg("Available / headroom memory")),
        `${formatBytes(h.availableMemoryBytes)} / ${formatBytes(h.totalMemoryBytes)}`,
        tr(
          msg("Limiting headroom: {headroom}, swap free: {swap}", {
            headroom: headroom !== null ? formatBytes(headroom) : UNKNOWN_METRIC,
            swap: h.swapFreeBytes != null ? formatBytes(h.swapFreeBytes) : UNKNOWN_METRIC,
          }),
        ),
      ),
      metricRow(
        "host-cpu-utilization",
        tr(msg("Host CPU utilization")),
        h.cpuUtilization !== null
          ? tr(
              msg("{cpu}% ({cores} cores)", {
                cpu: h.cpuUtilization.toFixed(1),
                cores: String(h.cpuCount),
              }),
            )
          : tr(msg("{cores} cores", { cores: String(h.cpuCount) })),
        h.cpuQuotaPercent != null
          ? tr(msg("CPU quota limit: {quota}%", { quota: String(h.cpuQuotaPercent) }))
          : undefined,
      ),
    );
  }
  rows.push(
    capMetric("host-disk-available", tr(msg("Disk available")), readDiskCapacity(h), "statfs", tr),
    capMetric(
      "host-gpu-available",
      tr(msg("GPU memory available")),
      readGpuCapacity(h),
      "nvidia-smi",
      tr,
    ),
  );
  if (t) {
    const { allT3 } = t.groups;
    rows.push(
      metricRow(
        "host-telemetry-processes",
        tr(msg("Tracked workspace processes")),
        `${allT3.processCount}`,
        tr(
          msg("RSS {rss} (peak {peak}), CPU {cpu}%", {
            rss: formatBytes(allT3.currentRssBytes),
            peak: formatBytes(allT3.peakRssBytes),
            cpu: allT3.currentCpuPercent.toFixed(1),
          }),
        ),
      ),
    );
    const stallRow = readEventLoopStallSummary(t, tr);
    if (stallRow) rows.push(stallRow);
  }
  return rows;
}

const sumCleanupBytes = (
  report: StorageCleanupReport | null | undefined,
  kind: StorageCleanupReport["entries"][number]["kind"],
) => {
  const vals = (report?.entries ?? []).filter((e) => e.kind === kind && e.bytes !== null);
  return vals.length > 0 ? vals.reduce((a, b) => a + (b.bytes ?? 0), 0) : null;
};

export function mapDiagnosticsFromResources(input: MapDiagnosticsInput): DiagnosticsSettingsData {
  const tr = input.translate ?? m;
  const telemetryMetrics = input.physicalResource
    ? buildHostResourceMetrics(input.physicalResource, tr)
    : [];

  if (input.usage) {
    const {
      completeness: c,
      knownRunCount: k,
      partialRunCount: p,
      unknownRunCount: u,
    } = input.usage;
    const unk = UNKNOWN_METRIC;
    telemetryMetrics.push(
      metricRow(
        "usage-completeness",
        tr(msg("Usage attribution completeness")),
        c === "complete"
          ? tr(msg("Complete"))
          : c === "partial"
            ? tr(msg("Partial ({metric})", { metric: unk }))
            : tr(msg("Unknown ({metric})", { metric: unk })),
        k !== null
          ? tr(
              msg("Known runs: {known}, partial: {partial}, unknown: {unknown}", {
                known: String(k),
                partial: String(p ?? 0),
                unknown: String(u ?? 0),
              }),
            )
          : undefined,
      ),
    );
  }

  const appDisplayName = input.appDisplayName ?? APP_DISPLAY_NAME;
  const appVersion = input.appVersion ?? APP_VERSION;
  const serverVersion = input.serverConfig?.environment.serverVersion ?? null;
  const lic = input.thirdPartyLicenseCount;
  const verDetail =
    lic !== undefined && lic !== null
      ? tr(
          msg("Server {server} · {count} third-party licenses attributed", {
            server: serverVersion ?? UNKNOWN_METRIC,
            count: String(lic),
          }),
        )
      : serverVersion
        ? tr(
            msg("Server {server} · Third-party notices available at /third-party-licenses.json", {
              server: serverVersion,
            }),
          )
        : tr(msg("Third-party notices available at /third-party-licenses.json"));

  const extraMetrics = [
    ...telemetryMetrics,
    metricRow(
      "app-version-and-licenses",
      tr(msg("Version & Open-Source Licenses")),
      `${appDisplayName} ${appVersion}`,
      verDetail,
    ),
  ];

  const sqlitePath =
    input.sqlitePath?.trim() ||
    readStr(input.serverConfig, "databasePath") ||
    readStr(input.serverConfig?.observability, "databasePath") ||
    readStr(input.databaseStorage, "databasePath") ||
    UNKNOWN_METRIC;
  const logsDirectoryPath = input.serverConfig?.observability.logsDirectoryPath?.trim() || null;
  const sqliteBytes = input.databaseStorage?.databaseBytes ?? null;
  const reclaimBytes = input.databaseStorage?.reclaimableBytes ?? null;
  const reclaimableSizeLabel =
    reclaimBytes !== null && reclaimBytes > 0 ? formatBytes(reclaimBytes) : null;
  const canReclaimDatabase = Boolean(input.databaseStorage?.canReclaim && reclaimableSizeLabel);
  const cleanupBytes =
    sumCleanupBytes(input.storageCleanupReport, "browser-artifacts") ??
    (input.storageCleanupReport && input.storageCleanupReport.bytesFreed > 0
      ? input.storageCleanupReport.bytesFreed
      : null);
  const logsBytes = sumCleanupBytes(input.storageCleanupReport, "logs");
  const sqliteSizeLabel =
    sqliteBytes === null
      ? UNKNOWN_METRIC
      : reclaimableSizeLabel
        ? tr(
            msg("{total} ({reclaimable} reclaimable)", {
              total: formatBytes(sqliteBytes),
              reclaimable: reclaimableSizeLabel,
            }),
          )
        : formatBytes(sqliteBytes);
  const cacheSizeLabel = cleanupBytes !== null ? formatBytes(cleanupBytes) : UNKNOWN_METRIC;
  const logsSizeLabel = logsBytes !== null ? formatBytes(logsBytes) : UNKNOWN_METRIC;

  const summaryLines = [
    `App: ${appDisplayName} ${appVersion}`,
    `Server: ${serverVersion ?? UNKNOWN_METRIC}`,
    `SQLite database: ${sqlitePath} (${sqliteSizeLabel})`,
    `Media cache: ${cacheSizeLabel}`,
    `Logs: ${logsSizeLabel}${logsDirectoryPath ? ` (${logsDirectoryPath})` : ""}`,
    ...(input.serverProviders?.length
      ? [
          `Runtimes & providers: ${input.serverProviders
            .map(
              (p) =>
                `${p.displayName ?? p.driver}${p.version?.trim() ? ` v${p.version.trim()}` : ""} [${p.status}, ${p.models.length} models]`,
            )
            .join("; ")}`,
        ]
      : []),
    ...telemetryMetrics.map((r) => `${r.label}: ${r.sizeLabel}${r.detail ? ` (${r.detail})` : ""}`),
  ];

  return {
    sqlitePath,
    sqliteSizeLabel,
    reclaimableSizeLabel,
    canReclaimDatabase,
    cacheSizeLabel,
    logsSizeLabel,
    logsDirectoryPath,
    appDisplayName,
    appVersion,
    serverVersion,
    telemetryMetrics,
    extraMetrics,
    diagnosticsSummaryText: summaryLines.join("\n"),
  };
}

export const HOST_RESOURCE_HISTORY_WINDOW_MS = 15 * 60_000;
export const HOST_RESOURCE_HISTORY_BUCKET_MS = 30_000;

export interface HostResourceSeriesInput {
  readonly readAt: DateTime.Utc;
  readonly windowMs: number;
  readonly bucketMs: number;
  readonly retainedSampleCount: number;
  readonly nativeStatus: string | null;
  readonly buckets: ReadonlyArray<{
    readonly startedAt: DateTime.Utc;
    readonly endedAt: DateTime.Utc;
    readonly sampleCount?: number;
    readonly avgCpuPercent: number;
    readonly maxRssBytes: number;
  }>;
}

export interface HostRssBucket {
  readonly startMs: number;
  readonly endMs: number;
  readonly bytes: number | null;
}

export interface HostRssHistory {
  readonly readAtMs: number;
  readonly windowMs: number;
  readonly bucketMs: number;
  readonly buckets: readonly HostRssBucket[];
}

export interface HostProcessSampleInput {
  readonly pid: number;
  readonly startTimeMs: number | null;
  readonly command: string;
  readonly cpuPercent: number | null;
  readonly rssBytes: number | null;
  readonly depth: number;
  readonly signalable: boolean;
}

export interface HostAlertRow {
  readonly id: string;
  readonly kind: "oom" | "pressure" | "workspace_conflict" | "other";
  readonly summary: string;
  readonly occurredAtLabel: string;
}

export interface HostResourcePanelModel {
  readonly historyState: "unknown" | "empty" | "ready";
  readonly historySource: "tracked-processes" | "backend-processes" | null;
  readonly cpuSeries: readonly (number | null)[];
  readonly rssHistory: HostRssHistory | null;
  readonly processes: readonly HostProcessSampleInput[];
  readonly processState: "unknown" | "empty" | "ready";
  readonly botShareState: "unknown" | "local-roots";
  readonly localPiRoots?: readonly {
    readonly botLabel: string;
    readonly pid: number;
    readonly cpuPercent: number | null;
    readonly rssBytes: number | null;
  }[];
  readonly queueState: "unknown" | "empty" | "ready";
  readonly queue: readonly {
    readonly id: string;
    readonly phase: string;
    readonly waitReason: string | null;
    readonly queuePosition: number | null;
    readonly botLabel: string | null;
  }[];
  readonly alerts: readonly HostAlertRow[];
  readonly alertState: "unknown" | "empty" | "ready";
}

const finiteOrNull = (v: number | null | undefined): number | null =>
  v !== null && v !== undefined && Number.isFinite(v) && v >= 0 ? v : null;

function seriesFromHistory(history: HostResourceSeriesInput | null, failed: boolean) {
  const unknown = { state: "unknown" as const, cpu: [], rss: null };
  if (failed || history === null || history.windowMs <= 0 || history.bucketMs <= 0) return unknown;
  const readAtMs = DateTime.toEpochMillis(history.readAt);
  const buckets = history.buckets.flatMap((b) => {
    const startMs = DateTime.toEpochMillis(b.startedAt);
    const endMs = DateTime.toEpochMillis(b.endedAt);
    if (startMs >= endMs || startMs < readAtMs - history.windowMs || endMs > readAtMs) return [];
    // Legacy peers used zero-filled buckets without sampleCount. Positive RSS
    // implies a sample; zero on its own does not.
    const seen = b.sampleCount === undefined ? b.maxRssBytes > 0 : b.sampleCount > 0;
    return [
      {
        startMs,
        endMs,
        bytes: seen ? finiteOrNull(b.maxRssBytes) : null,
        cpuPercent: seen ? finiteOrNull(b.avgCpuPercent) : null,
      },
    ];
  });
  if (history.retainedSampleCount === 0 || !buckets.some((bucket) => bucket.bytes !== null)) {
    return history.nativeStatus === "unavailable" || history.nativeStatus === "stopped"
      ? unknown
      : { state: "empty" as const, cpu: [], rss: null };
  }
  return {
    state: "ready" as const,
    cpu: buckets.map((b) => b.cpuPercent),
    rss: {
      readAtMs,
      windowMs: history.windowMs,
      bucketMs: history.bucketMs,
      buckets,
    },
  };
}

export function mapHostResourcePanel(input: {
  readonly telemetryHistory: HostResourceSeriesInput | null;
  readonly telemetryHistoryFailed: boolean;
  readonly processHistory: HostResourceSeriesInput | null;
  readonly processHistoryFailed: boolean;
  readonly processSamples: readonly HostProcessSampleInput[] | null;
  readonly processSamplesFailed: boolean;
  readonly localPiRoots?: ServerProcessDiagnosticsResult["localPiRoots"];
  readonly admissionStatus: "idle" | "loading" | "ready" | "error";
  readonly operations: ReadonlyArray<{
    readonly operationId: string;
    readonly phase: string;
    readonly waitReason: string | null;
    readonly queuePosition: number | null;
    readonly runId: string | null;
  }>;
  readonly notices: ReadonlyArray<{
    readonly noticeId: string;
    readonly kind: string;
    readonly summary: string;
    readonly occurredAt: DateTime.Utc;
  }> | null;
  readonly botNames: ReadonlyMap<string, string>;
  readonly runBotIds: ReadonlyMap<string, string>;
}): HostResourcePanelModel {
  const [telemetry, processSeries] = [
    seriesFromHistory(input.telemetryHistory, input.telemetryHistoryFailed),
    seriesFromHistory(input.processHistory, input.processHistoryFailed),
  ];
  const useFallback =
    telemetry.state === "unknown" ||
    (telemetry.state === "empty" && processSeries.state === "ready");
  const history = useFallback ? processSeries : telemetry;
  const processesReady = !input.processSamplesFailed && input.processSamples;
  const processes = processesReady
    ? processesReady.map((s) => ({
        ...s,
        cpuPercent: finiteOrNull(s.cpuPercent),
        rssBytes: finiteOrNull(s.rssBytes),
      }))
    : [];
  const queueKnown = input.admissionStatus === "ready";
  const queue = queueKnown
    ? input.operations.map((op) => {
        const botId = op.runId ? input.runBotIds.get(op.runId) : undefined;
        return {
          id: op.operationId,
          phase: op.phase,
          waitReason: op.waitReason,
          queuePosition: op.queuePosition,
          botLabel: botId ? (input.botNames.get(botId) ?? botId) : null,
        };
      })
    : [];
  const alerts: HostAlertRow[] =
    queueKnown && input.notices
      ? input.notices.map((n) => ({
          id: n.noticeId,
          kind: ALERT_KINDS[n.kind] ?? "other",
          summary: n.summary,
          occurredAtLabel: DateTime.formatIso(n.occurredAt),
        }))
      : [];
  const localPiRoots = (input.localPiRoots ?? []).flatMap((r) => {
    const botLabel = input.botNames.get(r.botId);
    return botLabel
      ? [
          {
            botLabel,
            pid: r.pid,
            cpuPercent: finiteOrNull(r.cpuPercent),
            rssBytes: finiteOrNull(r.rssBytes),
          },
        ]
      : [];
  });
  return {
    historyState: history.state,
    historySource:
      history.state !== "ready" ? null : useFallback ? "backend-processes" : "tracked-processes",
    cpuSeries: history.cpu,
    rssHistory: history.rss,
    processes,
    processState: processesReady ? (processes.length === 0 ? "empty" : "ready") : "unknown",
    botShareState: localPiRoots.length > 0 ? "local-roots" : "unknown",
    localPiRoots,
    queueState: queueKnown ? (queue.length === 0 ? "empty" : "ready") : "unknown",
    queue,
    alerts,
    alertState: queueKnown && input.notices ? (alerts.length === 0 ? "empty" : "ready") : "unknown",
  };
}

export const shouldMountHostResourceLive = (open: boolean, environmentId: string | null) =>
  open && environmentId !== null;
