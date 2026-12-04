import type {
  DatabaseStorageStatus,
  HostResourcesSnapshot,
  ResourceTelemetrySnapshot,
  ServerConfig,
  ServerProvider,
  StorageCleanupReport,
} from "@exodus/contracts/host";
import { msg } from "gt-react";

import { APP_DISPLAY_NAME, APP_VERSION } from "~/host/branding";
import { m, type MessageResolver } from "~/i18n/messages";
import { formatBytes } from "~/ui/formatBytes";
import type { ExodusPhysicalResourceState } from "~/state/exodus";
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
  const logsSizeLabel =
    logsBytes !== null ? formatBytes(logsBytes) : (logsDirectoryPath ?? UNKNOWN_METRIC);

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
