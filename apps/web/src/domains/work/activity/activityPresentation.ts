import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { PhysicalResourceOperationalNotice } from "@exodus/contracts/host";
import type { ActivityFeedFilter } from "@exodus/contracts/protocol/resource-ref";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import {
  formatActivitySourceKindLabel,
  normalizeActivityAlertSourceId,
} from "./activityAlertPreferences";
import type { ActivityEntryTone } from "./activityTypes";

export function formatInstantIso(value: unknown): string {
  if (typeof value === "string") return value;
  if (DateTime.isDateTime(value)) return DateTime.formatIso(value);
  return new Date(0).toISOString();
}

export function formatTs(formatter: Intl.DateTimeFormat, iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : formatter.format(new Date(parsed));
}

export function formatGapWindowLabel(input: {
  readonly fromAt: string | null;
  readonly throughAt: string | null;
  readonly lastSyncAt: string | null;
  readonly formatter: Intl.DateTimeFormat;
  readonly resolve: MessageResolver;
}): string {
  const { fromAt, throughAt, lastSyncAt, formatter, resolve } = input;
  if (fromAt !== null && throughAt !== null) {
    return resolve(
      msg("{from} to {through}", {
        from: formatTs(formatter, fromAt),
        through: formatTs(formatter, throughAt),
      }),
    );
  }
  if (fromAt !== null) return resolve(msg("Since {from}", { from: formatTs(formatter, fromAt) }));
  if (throughAt !== null) {
    return resolve(msg("Up to {through}", { through: formatTs(formatter, throughAt) }));
  }
  if (lastSyncAt !== null) {
    return resolve(msg("Last synced {time}", { time: formatTs(formatter, lastSyncAt) }));
  }
  return resolve(msg("Gap window unavailable"));
}

export function formatWorkDeliveryStatus(
  status: string,
  resolve: MessageResolver,
): { readonly label: string; readonly tone: ActivityEntryTone } {
  switch (status) {
    case "result_published":
      return { label: resolve(msg("Completed")), tone: "completed" };
    case "waiting_notice":
      return { label: resolve(msg("Waiting")), tone: "warning" };
    case "cancelled_notice":
      return { label: resolve(msg("Cancelled")), tone: "neutral" };
    case "archived_late_result":
      return { label: resolve(msg("Late result archived")), tone: "neutral" };
    default:
      return { label: status, tone: "neutral" };
  }
}

export function formatObservationDeliveryStatus(
  status: string,
  resolve: MessageResolver,
): { readonly label: string; readonly tone: ActivityEntryTone } {
  switch (status) {
    case "delivered":
    case "admitted":
      return { label: resolve(msg("Delivered")), tone: "completed" };
    case "pending":
      return { label: resolve(msg("Pending")), tone: "neutral" };
    case "failed":
      return { label: resolve(msg("Failed")), tone: "error" };
    case "denied_auth":
      return { label: resolve(msg("Authorization denied")), tone: "error" };
    case "suppressed_quota":
      return { label: resolve(msg("Rate limited")), tone: "warning" };
    case "suppressed_offline":
      return { label: resolve(msg("Held while offline")), tone: "warning" };
    case "withheld_rule_paused":
      return { label: resolve(msg("Rule paused")), tone: "warning" };
    case "unknown":
      return { label: resolve(msg("Checking outcome")), tone: "warning" };
    case "expired":
      return { label: resolve(msg("Expired")), tone: "neutral" };
    case "unsupported_source":
      return { label: resolve(msg("Unsupported source")), tone: "warning" };
    default:
      return { label: status, tone: "neutral" };
  }
}

export function formatHostNoticeMeta(
  kind: PhysicalResourceOperationalNotice["kind"],
  resolve: MessageResolver,
): { readonly label: string; readonly tone: ActivityEntryTone } {
  switch (kind) {
    case "pressure_threshold":
      return { label: resolve(msg("Memory pressure")), tone: "warning" };
    case "oom_confirmed":
      return { label: resolve(msg("Out of memory")), tone: "error" };
    case "wait_entered":
      return { label: resolve(msg("Resource wait")), tone: "warning" };
    case "wait_recovered":
      return { label: resolve(msg("Recovered")), tone: "completed" };
    case "cleanup_unknown_quarantined":
      return { label: resolve(msg("Cleanup check")), tone: "error" };
    case "workspace_conflict":
      return { label: resolve(msg("Workspace conflict")), tone: "warning" };
  }
}

export function matchesSourceKindFilter(
  filter: ActivityFeedFilter | undefined,
  sourceKind: string,
): boolean {
  if (filter?.sourceKind === undefined) return true;
  return (
    sourceKind === filter.sourceKind ||
    normalizeActivityAlertSourceId(sourceKind) === normalizeActivityAlertSourceId(filter.sourceKind)
  );
}

export function buildActiveScopeLabel(
  filter: ActivityFeedFilter | undefined,
  domainState: DomainProjectionState,
  observationState: ObservationProjectionState,
  resolve: MessageResolver,
): string | null {
  if (!filter) return null;
  const parts: string[] = [];
  if (filter.botId !== undefined) parts.push(domainState.bots[filter.botId]?.name ?? filter.botId);
  if (filter.subscriptionId !== undefined) {
    const kind = observationState.subscriptions[filter.subscriptionId]?.sourceKind;
    if (!kind || filter.sourceKind === undefined || !matchesSourceKindFilter(filter, kind))
      parts.push(formatActivitySourceKindLabel(kind, resolve));
  }
  if (filter.sourceKind !== undefined) {
    parts.push(formatActivitySourceKindLabel(filter.sourceKind, resolve));
  }
  if (filter.projectId !== undefined) parts.push(filter.projectId);
  if (filter.botlessOnly === true) parts.push(resolve(msg("Environment only")));
  return parts.length > 0 ? parts.join(" · ") : null;
}
