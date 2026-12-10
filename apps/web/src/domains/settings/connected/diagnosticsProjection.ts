import type {
  DatabaseStorageStatus,
  HostResourcesSnapshot,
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
import { APP_DISPLAY_NAME, APP_VERSION } from "~/host/branding";
import { m, type MessageResolver } from "~/i18n/messages";
import { formatBytes } from "~/ui/formatBytes";
import type { ExodusPhysicalResourceState } from "~/environments/exodus";
import {
  UNKNOWN_METRIC,
  type DiagnosticsSettingsData,
  type StorageMetricRow,
} from "../settingsTypes";
import type { UsageProjectionResult } from "./personaProfileAdapter";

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

function readOptionalStringField(value: unknown, key: string): string | null {
  if (value === null || typeof value !== "object") return null;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "string" && candidate.trim().length > 0 ? candidate.trim() : null;
}

function readEventLoopStallSummary(
  telemetry: ResourceTelemetrySnapshot,
  translate: MessageResolver,
): StorageMetricRow | null {
  const record = telemetry as unknown as Record<string, unknown>;
  const stalls = record.eventLoopStalls ?? record.eventLoop;
  if (stalls && typeof stalls === "object" && !Array.isArray(stalls)) {
    const stallObj = stalls as Record<string, unknown>;
    const count =
      typeof stallObj.count === "number"
        ? stallObj.count
        : typeof stallObj.stallCount === "number"
          ? stallObj.stallCount
          : null;
    const maxMs =
      typeof stallObj.maxDurationMs === "number"
        ? stallObj.maxDurationMs
        : typeof stallObj.maxMs === "number"
          ? stallObj.maxMs
          : null;
    if (count !== null) {
      return {
        id: "host-event-loop-stalls",
        label: translate(msg("Event-loop stalls")),
        sizeLabel: String(count),
        ...(maxMs !== null
          ? {
              detail: translate(msg("Max stall: {ms} ms", { ms: String(Math.round(maxMs)) })),
            }
          : {}),
      };
    }
  }
  const directCount = record.eventLoopStallCount;
  if (typeof directCount === "number" && Number.isFinite(directCount)) {
    return {
      id: "host-event-loop-stalls",
      label: translate(msg("Event-loop stalls")),
      sizeLabel: String(directCount),
    };
  }
  return null;
}

function buildHostResourceMetrics(
  physical: ExodusPhysicalResourceState,
  translate: MessageResolver,
): StorageMetricRow[] {
  const rows: StorageMetricRow[] = [];
  const wait = physical.waitSummary;
  const host: HostResourcesSnapshot | null = physical.hostResources.state;
  const telemetry: ResourceTelemetrySnapshot | null = physical.telemetry.state;

  rows.push({
    id: "host-resources-pressure",
    label: translate(msg("Host resource status")),
    sizeLabel: wait.status,
    detail: translate(
      msg("{domain} ({containment}), freshness: {freshness}", {
        domain: wait.memoryDomain,
        containment: wait.containment,
        freshness: wait.freshnessStatus,
      }),
    ),
  });

  if (host) {
    const headroomBytes = host.limitingHeadroomBytes ?? wait.limitingHeadroomBytes;
    const swapFreeBytes = host.swapFreeBytes ?? null;
    rows.push({
      id: "host-memory-headroom",
      label: translate(msg("Available / headroom memory")),
      sizeLabel: `${formatBytes(host.availableMemoryBytes)} / ${formatBytes(host.totalMemoryBytes)}`,
      detail: translate(
        msg("Limiting headroom: {headroom}, swap free: {swap}", {
          headroom: headroomBytes !== null ? formatBytes(headroomBytes) : UNKNOWN_METRIC,
          swap: swapFreeBytes !== null ? formatBytes(swapFreeBytes) : UNKNOWN_METRIC,
        }),
      ),
    });
    const cpuDetail =
      host.cpuQuotaPercent !== undefined && host.cpuQuotaPercent !== null
        ? translate(msg("CPU quota limit: {quota}%", { quota: String(host.cpuQuotaPercent) }))
        : undefined;
    rows.push({
      id: "host-cpu-utilization",
      label: translate(msg("Host CPU utilization")),
      sizeLabel:
        host.cpuUtilization !== null
          ? translate(
              msg("{cpu}% ({cores} cores)", {
                cpu: host.cpuUtilization.toFixed(1),
                cores: String(host.cpuCount),
              }),
            )
          : translate(msg("{cores} cores", { cores: String(host.cpuCount) })),
      ...(cpuDetail !== undefined ? { detail: cpuDetail } : {}),
    });
  }

  rows.push(
    capacityMetric(
      "host-disk-available",
      translate(msg("Disk available")),
      readDiskCapacity(host),
      translate(msg("Measured by {source}.", { source: "statfs" })),
      translate,
    ),
  );
  rows.push(
    capacityMetric(
      "host-gpu-available",
      translate(msg("GPU memory available")),
      readGpuCapacity(host),
      translate(msg("Measured by {source}.", { source: "nvidia-smi" })),
      translate,
    ),
  );

  if (telemetry) {
    rows.push({
      id: "host-telemetry-processes",
      label: translate(msg("Tracked workspace processes")),
      sizeLabel: `${telemetry.groups.allT3.processCount}`,
      detail: translate(
        msg("RSS {rss} (peak {peak}), CPU {cpu}%", {
          rss: formatBytes(telemetry.groups.allT3.currentRssBytes),
          peak: formatBytes(telemetry.groups.allT3.peakRssBytes),
          cpu: telemetry.groups.allT3.currentCpuPercent.toFixed(1),
        }),
      ),
    });
    const stallRow = readEventLoopStallSummary(telemetry, translate);
    if (stallRow) rows.push(stallRow);
  }

  return rows;
}

function capacityMetric(
  id: string,
  label: string,
  reading: CapacityReading,
  measuredDetail: string,
  translate: MessageResolver,
): StorageMetricRow {
  if (reading.state === "unknown") {
    return {
      id,
      label,
      sizeLabel: translate(msg("Not detected")),
      detail: translate(msg("No measurement. This is not zero.")),
    };
  }
  return {
    id,
    label,
    sizeLabel: formatBytes(reading.bytes),
    detail: measuredDetail,
  };
}

function sumCleanupEntryBytes(
  report: StorageCleanupReport | null | undefined,
  kind: StorageCleanupReport["entries"][number]["kind"],
): number | null {
  if (!report) return null;
  let total = 0;
  let hasMeasured = false;
  for (const entry of report.entries) {
    if (entry.kind === kind && entry.bytes !== null) {
      total += entry.bytes;
      hasMeasured = true;
    }
  }
  return hasMeasured ? total : null;
}

function buildDiagnosticsSummaryText(input: {
  readonly appDisplayName: string;
  readonly appVersion: string;
  readonly serverVersion: string | null;
  readonly sqlitePath: string;
  readonly sqliteSizeLabel: string;
  readonly cacheSizeLabel: string;
  readonly logsSizeLabel: string;
  readonly logsDirectoryPath: string | null;
  readonly providers?: ReadonlyArray<ServerProvider> | null | undefined;
  readonly telemetryMetrics: ReadonlyArray<StorageMetricRow>;
}): string {
  const lines: string[] = [
    `App: ${input.appDisplayName} ${input.appVersion}`,
    `Server: ${input.serverVersion ?? UNKNOWN_METRIC}`,
    `SQLite database: ${input.sqlitePath} (${input.sqliteSizeLabel})`,
    `Media cache: ${input.cacheSizeLabel}`,
    `Logs: ${input.logsSizeLabel}${input.logsDirectoryPath ? ` (${input.logsDirectoryPath})` : ""}`,
  ];

  if (input.providers && input.providers.length > 0) {
    const providerLines = input.providers.map((provider) => {
      const version = provider.version?.trim() ? ` v${provider.version.trim()}` : "";
      return `${provider.displayName ?? provider.driver}${version} [${provider.status}, ${provider.models.length} models]`;
    });
    lines.push(`Runtimes & providers: ${providerLines.join("; ")}`);
  }

  for (const row of input.telemetryMetrics) {
    lines.push(`${row.label}: ${row.sizeLabel}${row.detail ? ` (${row.detail})` : ""}`);
  }

  return lines.join("\n");
}

export function mapDiagnosticsFromResources(input: MapDiagnosticsInput): DiagnosticsSettingsData {
  const translate = input.translate ?? m;
  const telemetryMetrics: StorageMetricRow[] = [];

  if (input.physicalResource) {
    telemetryMetrics.push(...buildHostResourceMetrics(input.physicalResource, translate));
  }

  if (input.usage) {
    const completenessText =
      input.usage.completeness === "complete"
        ? translate(msg("Complete"))
        : input.usage.completeness === "partial"
          ? translate(msg("Partial ({metric})", { metric: UNKNOWN_METRIC }))
          : translate(msg("Unknown ({metric})", { metric: UNKNOWN_METRIC }));
    const usageDetail =
      input.usage.knownRunCount !== null
        ? translate(
            msg("Known runs: {known}, partial: {partial}, unknown: {unknown}", {
              known: String(input.usage.knownRunCount),
              partial: String(input.usage.partialRunCount ?? 0),
              unknown: String(input.usage.unknownRunCount ?? 0),
            }),
          )
        : undefined;
    telemetryMetrics.push({
      id: "usage-completeness",
      label: translate(msg("Usage attribution completeness")),
      sizeLabel: completenessText,
      ...(usageDetail !== undefined ? { detail: usageDetail } : {}),
    });
  }

  const appDisplayName = input.appDisplayName ?? APP_DISPLAY_NAME;
  const appVersion = input.appVersion ?? APP_VERSION;
  const serverVersion = input.serverConfig?.environment.serverVersion ?? null;
  const versionAndLicensesRow: StorageMetricRow = {
    id: "app-version-and-licenses",
    label: translate(msg("Version & Open-Source Licenses")),
    sizeLabel: `${appDisplayName} ${appVersion}`,
    detail:
      input.thirdPartyLicenseCount !== undefined && input.thirdPartyLicenseCount !== null
        ? translate(
            msg("Server {server} · {count} third-party licenses attributed", {
              server: serverVersion ?? UNKNOWN_METRIC,
              count: String(input.thirdPartyLicenseCount),
            }),
          )
        : serverVersion
          ? translate(
              msg("Server {server} · Third-party notices available at /third-party-licenses.json", {
                server: serverVersion,
              }),
            )
          : translate(msg("Third-party notices available at /third-party-licenses.json")),
  };
  const extraMetrics: StorageMetricRow[] = [...telemetryMetrics, versionAndLicensesRow];

  const resolvedSqlitePath =
    input.sqlitePath?.trim() ||
    readOptionalStringField(input.serverConfig, "databasePath") ||
    readOptionalStringField(input.serverConfig?.observability, "databasePath") ||
    readOptionalStringField(input.databaseStorage, "databasePath") ||
    UNKNOWN_METRIC;

  const logsDirectoryPath = input.serverConfig?.observability.logsDirectoryPath?.trim() || null;
  const sqliteBytes = input.databaseStorage?.databaseBytes ?? null;
  const reclaimableBytes = input.databaseStorage?.reclaimableBytes ?? null;
  const reclaimableSizeLabel =
    reclaimableBytes !== null && reclaimableBytes > 0 ? formatBytes(reclaimableBytes) : null;
  const canReclaimDatabase = Boolean(
    input.databaseStorage?.canReclaim && reclaimableBytes !== null && reclaimableBytes > 0,
  );
  const cleanupBytes =
    sumCleanupEntryBytes(input.storageCleanupReport, "browser-artifacts") ??
    (input.storageCleanupReport && input.storageCleanupReport.bytesFreed > 0
      ? input.storageCleanupReport.bytesFreed
      : null);
  const logsBytes = sumCleanupEntryBytes(input.storageCleanupReport, "logs");

  const sqliteSizeLabel =
    sqliteBytes !== null
      ? reclaimableSizeLabel
        ? translate(
            msg("{total} ({reclaimable} reclaimable)", {
              total: formatBytes(sqliteBytes),
              reclaimable: reclaimableSizeLabel,
            }),
          )
        : formatBytes(sqliteBytes)
      : UNKNOWN_METRIC;
  const cacheSizeLabel = cleanupBytes !== null ? formatBytes(cleanupBytes) : UNKNOWN_METRIC;
  const logsSizeLabel = logsBytes !== null ? formatBytes(logsBytes) : UNKNOWN_METRIC;

  const diagnosticsSummaryText = buildDiagnosticsSummaryText({
    appDisplayName,
    appVersion,
    serverVersion,
    sqlitePath: resolvedSqlitePath,
    sqliteSizeLabel,
    cacheSizeLabel,
    logsSizeLabel,
    logsDirectoryPath,
    providers: input.serverProviders,
    telemetryMetrics,
  });

  return {
    sqlitePath: resolvedSqlitePath,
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
    diagnosticsSummaryText,
  };
}

export const HOST_RESOURCE_HISTORY_WINDOW_MS = 15 * 60_000;
export const HOST_RESOURCE_HISTORY_BUCKET_MS = 30_000;

export interface HostResourceSeriesInput {
  readonly retainedSampleCount: number;
  readonly nativeStatus: string | null;
  readonly buckets: ReadonlyArray<{
    readonly startedAt: DateTime.Utc;
    readonly sampleCount?: number;
    readonly avgCpuPercent: number;
    readonly maxRssBytes: number;
  }>;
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

export interface HostResourcePanelModel {
  readonly historyState: "unknown" | "empty" | "ready";
  readonly historySource: "tracked-processes" | "backend-processes" | null;
  readonly cpuSeries: readonly (number | null)[];
  readonly memorySeries: readonly (number | null)[];
  readonly processes: readonly HostProcessSampleInput[];
  readonly processState: "unknown" | "empty" | "ready";
  readonly botShareState: "unknown" | "local-roots";
  readonly localPiRoots?: readonly LocalPiResourceRow[];
  readonly queueState: "unknown" | "empty" | "ready";
  readonly queue: readonly HostAdmissionRow[];
  readonly alerts: readonly HostAlertRow[];
  readonly alertState: "unknown" | "empty" | "ready";
}

interface LocalPiResourceRow {
  readonly botLabel: string;
  readonly pid: number;
  readonly cpuPercent: number | null;
  readonly rssBytes: number | null;
}

export interface HostAdmissionRow {
  readonly id: string;
  readonly phase: string;
  readonly waitReason: string | null;
  readonly queuePosition: number | null;
  readonly botLabel: string | null;
}

export interface HostAlertRow {
  readonly id: string;
  readonly kind: "oom" | "pressure" | "workspace_conflict" | "other";
  readonly summary: string;
  readonly occurredAtLabel: string;
}

export interface MapHostResourcePanelInput {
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
}

function finiteOrNull(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function seriesFromHistory(
  history: HostResourceSeriesInput | null,
  failed: boolean,
): {
  readonly state: "unknown" | "empty" | "ready";
  readonly cpu: readonly (number | null)[];
  readonly memory: readonly (number | null)[];
} {
  if (failed || history === null) return { state: "unknown", cpu: [], memory: [] };
  if (
    history.buckets.length === 0 ||
    history.retainedSampleCount === 0 ||
    history.buckets.every((bucket) => bucket.sampleCount === 0)
  ) {
    const unavailable =
      history.nativeStatus === "unavailable" || history.nativeStatus === "stopped";
    return { state: unavailable ? "unknown" : "empty", cpu: [], memory: [] };
  }

  return {
    state: "ready",
    // Keep empty slots on the time axis. Legacy peers lack sampleCount; retain their values.
    cpu: history.buckets.map((bucket) =>
      bucket.sampleCount === 0 ? null : finiteOrNull(bucket.avgCpuPercent),
    ),
    memory: history.buckets.map((bucket) =>
      bucket.sampleCount === 0 ? null : finiteOrNull(bucket.maxRssBytes),
    ),
  };
}

function alertKind(kind: string): HostAlertRow["kind"] {
  if (kind === "oom_confirmed") return "oom";
  if (kind === "pressure_threshold") return "pressure";
  if (kind === "workspace_conflict") return "workspace_conflict";
  return "other";
}

export function mapHostResourcePanel(input: MapHostResourcePanelInput): HostResourcePanelModel {
  const telemetry = seriesFromHistory(input.telemetryHistory, input.telemetryHistoryFailed);
  const processSeries = seriesFromHistory(input.processHistory, input.processHistoryFailed);
  // Use an available measured series as a whole: do not splice the fallback’s
  // narrower backend samples into gaps in the all-Exodus-process series.
  const useFallback =
    telemetry.state === "unknown" ||
    (telemetry.state === "empty" && processSeries.state === "ready");
  const history = useFallback ? processSeries : telemetry;
  const cpuSeries = history.cpu;
  const memorySeries = history.memory;

  let processes: HostProcessSampleInput[] = [];
  let processState: HostResourcePanelModel["processState"] = "unknown";
  if (!input.processSamplesFailed && input.processSamples) {
    processes = input.processSamples.map((sample) => ({
      ...sample,
      cpuPercent: finiteOrNull(sample.cpuPercent),
      rssBytes: finiteOrNull(sample.rssBytes),
    }));
    processState = processes.length === 0 ? "empty" : "ready";
  }

  const queueKnown = input.admissionStatus === "ready";
  const queue = queueKnown
    ? input.operations.map((operation) => {
        const botId = operation.runId ? input.runBotIds.get(operation.runId) : undefined;
        const botLabel = botId ? (input.botNames.get(botId) ?? botId) : null;
        return {
          id: operation.operationId,
          phase: operation.phase,
          waitReason: operation.waitReason,
          queuePosition: operation.queuePosition,
          botLabel,
        };
      })
    : [];

  let alerts: HostAlertRow[] = [];
  let alertState: HostResourcePanelModel["alertState"] = "unknown";
  if (queueKnown && input.notices) {
    alerts = input.notices.map((notice) => ({
      id: notice.noticeId,
      kind: alertKind(notice.kind),
      summary: notice.summary,
      occurredAtLabel: DateTime.formatIso(notice.occurredAt),
    }));
    alertState = alerts.length === 0 ? "empty" : "ready";
  }

  const localPiRoots = (input.localPiRoots ?? []).flatMap((root): LocalPiResourceRow[] => {
    const botLabel = input.botNames.get(root.botId);
    return botLabel
      ? [
          {
            botLabel,
            pid: root.pid,
            cpuPercent: finiteOrNull(root.cpuPercent),
            rssBytes: finiteOrNull(root.rssBytes),
          },
        ]
      : [];
  });

  return {
    historyState: history.state,
    historySource:
      history.state !== "ready" ? null : useFallback ? "backend-processes" : "tracked-processes",
    cpuSeries,
    memorySeries,
    processes,
    processState,
    botShareState: localPiRoots.length > 0 ? "local-roots" : "unknown",
    localPiRoots,
    queueState: queueKnown ? (queue.length === 0 ? "empty" : "ready") : "unknown",
    queue,
    alerts,
    alertState,
  };
}

export function shouldMountHostResourceLive(open: boolean, environmentId: string | null): boolean {
  return open && environmentId !== null;
}
