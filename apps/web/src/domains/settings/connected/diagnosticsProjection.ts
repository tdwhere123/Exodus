import type {
  DatabaseStorageStatus,
  HostResourcesSnapshot,
  ResourceTelemetrySnapshot,
  ServerConfig,
  StorageCleanupReport,
} from "@exodus/contracts/host";
import { msg } from "gt-react";

import { APP_DISPLAY_NAME, APP_VERSION } from "~/host/branding";
import { m, type MessageResolver } from "~/i18n/messages";
import { formatBytes } from "~/lib/formatBytes";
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
  readonly databaseStorage?: DatabaseStorageStatus | null | undefined;
  readonly storageCleanupReport?: StorageCleanupReport | null | undefined;
  readonly usage?: UsageProjectionResult | null | undefined;
  readonly sqlitePath?: string | null | undefined;
  readonly appDisplayName?: string | undefined;
  readonly appVersion?: string | undefined;
  readonly thirdPartyLicenseCount?: number | null | undefined;
  readonly translate?: MessageResolver | undefined;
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

export function mapDiagnosticsFromResources(input: MapDiagnosticsInput): DiagnosticsSettingsData {
  const translate = input.translate ?? m;
  const extraMetrics: StorageMetricRow[] = [];

  if (input.physicalResource) {
    extraMetrics.push(...buildHostResourceMetrics(input.physicalResource, translate));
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
    extraMetrics.push({
      id: "usage-completeness",
      label: translate(msg("Usage attribution completeness")),
      sizeLabel: completenessText,
      ...(usageDetail !== undefined ? { detail: usageDetail } : {}),
    });
  }

  const appDisplayName = input.appDisplayName ?? APP_DISPLAY_NAME;
  const appVersion = input.appVersion ?? APP_VERSION;
  const serverVersion = input.serverConfig?.environment.serverVersion ?? null;
  extraMetrics.push({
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
              msg("Server {server} · Open-source notices in /settings/open-source-licenses", {
                server: serverVersion,
              }),
            )
          : translate(msg("Open-source notices available in /settings/open-source-licenses")),
  });

  const logsPath = input.serverConfig?.observability.logsDirectoryPath ?? UNKNOWN_METRIC;
  const sqliteBytes = input.databaseStorage?.databaseBytes ?? null;
  const reclaimableBytes = input.databaseStorage?.reclaimableBytes ?? null;
  const cleanupBytes =
    sumCleanupEntryBytes(input.storageCleanupReport, "browser-artifacts") ??
    (input.storageCleanupReport && input.storageCleanupReport.bytesFreed > 0
      ? input.storageCleanupReport.bytesFreed
      : null);
  const logsBytes = sumCleanupEntryBytes(input.storageCleanupReport, "logs");

  return {
    sqlitePath:
      input.sqlitePath?.trim() || (logsPath !== UNKNOWN_METRIC ? logsPath : UNKNOWN_METRIC),
    sqliteSizeLabel:
      sqliteBytes !== null
        ? reclaimableBytes !== null && reclaimableBytes > 0
          ? translate(
              msg("{total} ({reclaimable} reclaimable)", {
                total: formatBytes(sqliteBytes),
                reclaimable: formatBytes(reclaimableBytes),
              }),
            )
          : formatBytes(sqliteBytes)
        : UNKNOWN_METRIC,
    cacheSizeLabel: cleanupBytes !== null ? formatBytes(cleanupBytes) : UNKNOWN_METRIC,
    logsSizeLabel:
      logsBytes !== null
        ? formatBytes(logsBytes)
        : logsPath !== UNKNOWN_METRIC
          ? logsPath
          : UNKNOWN_METRIC,
    extraMetrics,
  };
}
