import {
  buildObservationNotificationFeed,
  emptyObservationProjectionState,
  isBotlessSubscription,
  selectObservationCursorHealth,
  selectSubscriptionsWithHistoryGap,
  type ObservationNotificationFeedItem,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  activityFeedItems,
  selectCurrentWorkAttempt,
  type ActivityFeedItem,
} from "@exodus/client-runtime/work";
import type { AutomationReportProjection } from "@exodus/contracts/automation";
import type { PhysicalResourceOperationalNotice } from "@exodus/contracts/host";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ActivityFeedFilter } from "@exodus/contracts/protocol/resource-ref";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { collectWiredObservationFacts, connectorUpdateTitle } from "./activityObservationFacts";
import {
  formatActivitySourceKindLabel,
  listActivityAlertSources,
  normalizeActivityAlertSourceId,
  resolveActivityAlertIntensity,
} from "./activityAlertPreferences";
import type {
  ActivityEntryTone,
  ActivityFeedCategory,
  ActivityHistoryGapNotice,
  ActivityHostStatusSummary,
  ActivityInProgressItem,
  ActivityPhysicalResourceInput,
  ActivitySourceAlertPreferences,
  ActivityStreamEntry,
  ProjectActivityFeedInput,
  ProjectedActivityFeed,
} from "./activityTypes";

export {
  ACTIVITY_ALERT_PREFERENCES_STORAGE_KEY,
  DEFAULT_ACTIVITY_ALERT_INTENSITY,
  DEFAULT_ACTIVITY_ALERT_PREFERENCES,
  type ActivityAlertSourceOption,
  type ActivityAlertStorageLike,
  type ActivityEntryTone,
  type ActivityFeedCategory,
  type ActivityHistoryGapNotice,
  type ActivityHostStatusSummary,
  type ActivityInProgressItem,
  type ActivityPhysicalResourceInput,
  type ActivitySourceAlertIntensity,
  type ActivitySourceAlertPreferences,
  type ActivityStreamEntry,
  type ProjectActivityFeedInput,
  type ProjectedActivityFeed,
} from "./activityTypes";
export {
  createActivityAlertPreferencesStore,
  defaultActivityAlertPreferencesStore,
  isSystemNotificationEnabled,
  loadActivityAlertPreferences,
  parseActivityAlertPreferences,
  resolveActivityAlertIntensity,
  saveActivityAlertPreferences,
  setActivitySourceAlertIntensity,
} from "./activityAlertPreferences";

function formatInstantIso(value: unknown): string {
  if (typeof value === "string") return value;
  if (DateTime.isDateTime(value)) return DateTime.formatIso(value);
  return new Date(0).toISOString();
}

function formatTs(formatter: Intl.DateTimeFormat, iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : formatter.format(new Date(parsed));
}

function formatGapWindowLabel(input: {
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

function formatWorkDeliveryStatus(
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

function formatObservationDeliveryStatus(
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

function formatHostNoticeMeta(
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

function matchesSourceKindFilter(
  filter: ActivityFeedFilter | undefined,
  sourceKind: string,
): boolean {
  if (filter?.sourceKind === undefined) return true;
  return (
    sourceKind === filter.sourceKind ||
    normalizeActivityAlertSourceId(sourceKind) === normalizeActivityAlertSourceId(filter.sourceKind)
  );
}

function collectInProgressItems(
  domainState: DomainProjectionState,
  filter: ActivityFeedFilter | undefined,
  formatter: Intl.DateTimeFormat,
  elapsedFormatter: Intl.RelativeTimeFormat,
  resolve: MessageResolver,
  now: number | undefined,
): ReadonlyArray<ActivityInProgressItem> {
  if (filter?.subscriptionId !== undefined || filter?.botlessOnly === true) return [];
  if (!matchesSourceKindFilter(filter, "background_work")) return [];

  const items: ActivityInProgressItem[] = [];
  for (const workItem of Object.values(domainState.workItems)) {
    if (workItem.status !== "open" && workItem.status !== "running") continue;
    if (filter?.botId !== undefined && workItem.responsibleBotId !== filter.botId) continue;
    if (filter?.projectId !== undefined && workItem.projectId !== filter.projectId) continue;

    const attempt = selectCurrentWorkAttempt(domainState, workItem.workItemId);
    const startedAt = attempt?.createdAt ?? workItem.updatedAt;
    const botName = domainState.bots[workItem.responsibleBotId]?.name ?? workItem.responsibleBotId;
    let elapsedLabel: string | null = null;
    if (now !== undefined) {
      const parsed = Date.parse(startedAt);
      if (!Number.isNaN(parsed)) {
        const minutes = Math.max(0, Math.floor((now - parsed) / 60_000));
        elapsedLabel =
          minutes === 0
            ? resolve(msg("Just started"))
            : elapsedFormatter.format(-minutes, "minute");
      }
    }
    items.push({
      id: `in-progress:${workItem.workItemId}`,
      workItemId: workItem.workItemId,
      title: workItem.title ?? workItem.goal,
      botId: workItem.responsibleBotId,
      botName,
      status: workItem.status,
      statusLabel:
        workItem.status === "open" ? resolve(msg("Starting")) : resolve(msg("In progress")),
      sourceLabel: botName,
      startedAt,
      timestampLabel: formatTs(formatter, startedAt),
      elapsedLabel,
      target: { kind: "background-work", filter: { workItemId: workItem.workItemId } },
    });
  }
  items.sort(
    (left, right) =>
      right.startedAt.localeCompare(left.startedAt) || left.id.localeCompare(right.id),
  );
  return items;
}

function collectHistoryGapNotices(
  observationState: ObservationProjectionState,
  filter: ActivityFeedFilter | undefined,
  alertPreferences: ActivitySourceAlertPreferences | undefined,
  formatter: Intl.DateTimeFormat,
  resolve: MessageResolver,
): ReadonlyArray<ActivityHistoryGapNotice> {
  const gaps = selectSubscriptionsWithHistoryGap(
    observationState,
    filter?.projectId === undefined ? undefined : { projectId: filter.projectId },
  );
  const result: ActivityHistoryGapNotice[] = [];
  for (const gap of gaps) {
    const sub = gap.subscription;
    if (filter?.subscriptionId !== undefined && sub.subscriptionId !== filter.subscriptionId)
      continue;
    if (filter?.botId !== undefined && sub.exclusiveBotId !== filter.botId) continue;
    if (filter?.botlessOnly === true && !isBotlessSubscription(sub)) continue;
    if (!matchesSourceKindFilter(filter, sub.sourceKind)) continue;

    const health = selectObservationCursorHealth(observationState, sub.subscriptionId);
    const gapInterval = [...health.coverageIntervals]
      .reverse()
      .find((interval) => interval.coverageMode === "history_gap");
    const coveredFromAt = gapInterval?.coveredFromAt ?? health.coveredFromAt;
    const coveredThroughAt = gapInterval?.coveredThroughAt ?? health.coveredThroughAt;
    const occurredAt = health.lastSyncAt ?? gapInterval?.createdAt ?? sub.updatedAt;
    const alertSourceId = normalizeActivityAlertSourceId(sub.sourceKind);

    result.push({
      id: `obs-gap:${sub.subscriptionId}`,
      subscriptionId: sub.subscriptionId,
      sourceKind: sub.sourceKind,
      sourceLabel: formatActivitySourceKindLabel(sub.sourceKind, resolve),
      gapReason: gap.gapReason,
      coveredFromAt,
      coveredThroughAt,
      lastSyncAt: health.lastSyncAt,
      gapWindowLabel: formatGapWindowLabel({
        fromAt: coveredFromAt,
        throughAt: coveredThroughAt,
        lastSyncAt: health.lastSyncAt,
        formatter,
        resolve,
      }),
      occurredAt,
      timestampLabel: formatTs(formatter, occurredAt),
      alertSourceId,
      alertIntensity: resolveActivityAlertIntensity(alertPreferences, alertSourceId),
      target: { kind: "observation", subscriptionId: sub.subscriptionId },
    });
  }
  result.sort(
    (left, right) =>
      right.occurredAt.localeCompare(left.occurredAt) || left.id.localeCompare(right.id),
  );
  return result;
}

interface MapContext {
  readonly domainState: DomainProjectionState;
  readonly observationState: ObservationProjectionState;
  readonly notificationFeedById: ReadonlyMap<string, ObservationNotificationFeedItem>;
  readonly gapBySubscriptionId: ReadonlyMap<ObservationSubscriptionId, ActivityHistoryGapNotice>;
  readonly reportsByDeliveryId: ReadonlyMap<string, AutomationReportProjection>;
  readonly filter: ActivityFeedFilter | undefined;
  readonly alertPreferences: ActivitySourceAlertPreferences | undefined;
  readonly formatter: Intl.DateTimeFormat;
  readonly resolve: MessageResolver;
}

function mapFeedItemToStreamEntry(
  item: ActivityFeedItem,
  ctx: MapContext,
): ActivityStreamEntry | null {
  const { domainState, observationState, filter, alertPreferences, formatter, resolve } = ctx;
  const sub =
    item.subscriptionId !== null ? observationState.subscriptions[item.subscriptionId] : undefined;
  if (filter?.botlessOnly === true) {
    if (item.kind === "work_delivery" || item.botId !== null) return null;
    if (sub !== undefined && !isBotlessSubscription(sub)) return null;
  }

  if (item.kind === "work_delivery") {
    if (!matchesSourceKindFilter(filter, "background_work")) return null;
    const delivery = domainState.workDeliveries[item.id.slice("work-delivery:".length)];
    const workItem = delivery ? domainState.workItems[delivery.workItemId] : undefined;
    const botName = item.botId ? (domainState.bots[item.botId]?.name ?? item.botId) : null;
    const statusInfo = formatWorkDeliveryStatus(item.status, resolve);
    return {
      id: item.id,
      entryKind: "work_delivery",
      category: "background-work",
      sourceKind: "background_work",
      alertSourceId: "background_work",
      alertIntensity: resolveActivityAlertIntensity(alertPreferences, "background_work"),
      title: item.title,
      detail: workItem && workItem.goal !== item.title ? workItem.goal : null,
      sourceLabel: botName ?? resolve(msg("Background work")),
      status: item.status,
      statusLabel: statusInfo.label,
      tone: statusInfo.tone,
      occurredAt: item.occurredAt,
      timestampLabel: formatTs(formatter, item.occurredAt),
      subscriptionId: null,
      botId: item.botId,
      projectId: item.projectId,
      target: item.target,
      secondaryTarget:
        delivery?.targetConversationId != null
          ? {
              kind: "conversation",
              conversationId: delivery.targetConversationId,
              presentation: "timeline",
            }
          : null,
      gapWindowLabel: null,
      hasHistoryGap: false,
      gapReason: null,
      wakesModel: item.wakesModel,
    };
  }

  if (item.kind === "observation_execution") {
    const sourceKind = sub?.sourceKind ?? "automations";
    if (
      filter?.sourceKind !== undefined &&
      filter.sourceKind !== "automations" &&
      !matchesSourceKindFilter(filter, sourceKind)
    ) {
      return null;
    }
    const deliveryId = item.id.slice("obs-execution:".length);
    const delivery = observationState.deliveries[deliveryId];
    const rule = delivery?.ruleId ? observationState.rules[delivery.ruleId] : undefined;
    const report = ctx.reportsByDeliveryId.get(deliveryId);
    const statusInfo = formatObservationDeliveryStatus(item.status, resolve);
    const botName = item.botId ? (domainState.bots[item.botId]?.name ?? item.botId) : null;
    const sourceLabel =
      botName !== null
        ? resolve(msg("Automation · {bot}", { bot: botName }))
        : sub
          ? resolve(
              msg("Automation · {target}", {
                target: formatActivitySourceKindLabel(sourceKind, resolve),
              }),
            )
          : resolve(msg("Automation"));
    return {
      id: item.id,
      entryKind: report ? "automation_report" : "automation_execution",
      category: "automations",
      sourceKind,
      alertSourceId: "automations",
      alertIntensity: resolveActivityAlertIntensity(alertPreferences, "automations"),
      title: report?.title ?? item.title,
      detail: report?.summary ?? delivery?.reason ?? null,
      sourceLabel,
      status: item.status,
      statusLabel: statusInfo.label,
      tone: statusInfo.tone,
      occurredAt: item.occurredAt,
      timestampLabel: formatTs(formatter, item.occurredAt),
      subscriptionId: item.subscriptionId,
      botId: item.botId,
      projectId: item.projectId,
      target: rule ? { kind: "automation", ruleId: rule.ruleId } : item.target,
      secondaryTarget: report
        ? {
            kind: "conversation",
            conversationId: report.targetConversationId,
            presentation: "timeline",
          }
        : item.target,
      gapWindowLabel: null,
      hasHistoryGap: false,
      gapReason: null,
      wakesModel: item.wakesModel,
    };
  }

  if (item.kind === "observation_gap") {
    const sourceKind = sub?.sourceKind ?? "environment";
    if (!matchesSourceKindFilter(filter, sourceKind)) return null;
    const gap =
      item.subscriptionId !== null ? ctx.gapBySubscriptionId.get(item.subscriptionId) : undefined;
    const alertSourceId = normalizeActivityAlertSourceId(sourceKind);
    const sourceLabel = gap?.sourceLabel ?? formatActivitySourceKindLabel(sourceKind, resolve);
    return {
      id: item.id,
      entryKind: "history_gap",
      category: "environment",
      sourceKind,
      alertSourceId,
      alertIntensity: resolveActivityAlertIntensity(alertPreferences, alertSourceId),
      title: resolve(msg("History gap in {target}", { target: sourceLabel })),
      detail: item.status,
      sourceLabel,
      status: "history_gap",
      statusLabel: resolve(msg("History gap")),
      tone: "warning",
      occurredAt: item.occurredAt,
      timestampLabel: formatTs(formatter, item.occurredAt),
      subscriptionId: item.subscriptionId,
      botId: item.botId,
      projectId: item.projectId,
      target: item.target,
      secondaryTarget: null,
      gapWindowLabel: gap?.gapWindowLabel ?? null,
      hasHistoryGap: true,
      gapReason: item.status,
      wakesModel: false,
    };
  }

  const notice = ctx.notificationFeedById.get(item.id);
  const sourceKind = sub?.sourceKind ?? notice?.deepLink?.sourceKind ?? "environment";
  if (!matchesSourceKindFilter(filter, sourceKind)) return null;
  const alertSourceId = normalizeActivityAlertSourceId(sourceKind);
  const statusInfo = formatObservationDeliveryStatus(item.status, resolve);
  const kindLabel = formatActivitySourceKindLabel(sourceKind, resolve);
  return {
    id: item.id,
    entryKind: "environment_event",
    category: "environment",
    sourceKind,
    alertSourceId,
    alertIntensity: resolveActivityAlertIntensity(alertPreferences, alertSourceId),
    title: connectorUpdateTitle(alertSourceId, resolve) ?? item.title,
    detail: notice?.hasHistoryGap ? (notice.gapReason ?? null) : null,
    sourceLabel: kindLabel,
    status: item.status,
    statusLabel: statusInfo.label,
    tone: notice?.hasHistoryGap && statusInfo.tone === "neutral" ? "warning" : statusInfo.tone,
    occurredAt: item.occurredAt,
    timestampLabel: formatTs(formatter, item.occurredAt),
    subscriptionId: item.subscriptionId,
    botId: item.botId,
    projectId: item.projectId,
    target: item.target,
    secondaryTarget: null,
    gapWindowLabel: null,
    hasHistoryGap: notice?.hasHistoryGap ?? false,
    gapReason: notice?.gapReason ?? null,
    wakesModel: false,
  };
}

function collectStandaloneAutomationReports(
  coveredDeliveryIds: ReadonlySet<string>,
  ctx: MapContext,
): ReadonlyArray<ActivityStreamEntry> {
  const { domainState, observationState, filter, alertPreferences, formatter, resolve } = ctx;
  const entries: ActivityStreamEntry[] = [];
  for (const report of Object.values(domainState.automationReports)) {
    if (coveredDeliveryIds.has(report.deliveryId)) continue;
    if (filter?.botId !== undefined && report.responsibleBotId !== filter.botId) continue;
    if (filter?.botlessOnly === true && report.responsibleBotId !== null) continue;
    const rule = observationState.rules[report.ruleId];
    if (filter?.subscriptionId !== undefined && rule?.subscriptionId !== filter.subscriptionId)
      continue;
    const projectId = rule?.targetProjectId ?? null;
    if (filter?.projectId !== undefined && projectId !== filter.projectId) continue;
    const sub = rule ? observationState.subscriptions[rule.subscriptionId] : undefined;
    const sourceKind = sub?.sourceKind ?? "automations";
    if (
      filter?.sourceKind !== undefined &&
      filter.sourceKind !== "automations" &&
      !matchesSourceKindFilter(filter, sourceKind)
    ) {
      continue;
    }
    const isWithheld = report.deliveryStatus === "withheld_disclosure";
    entries.push({
      id: `automation-report:${report.reportId}`,
      entryKind: "automation_report",
      category: "automations",
      sourceKind,
      alertSourceId: "automations",
      alertIntensity: resolveActivityAlertIntensity(alertPreferences, "automations"),
      title: report.title,
      detail: isWithheld ? (report.withheldReason ?? report.summary) : report.summary,
      sourceLabel: report.author.label,
      status: report.deliveryStatus,
      statusLabel: isWithheld ? resolve(msg("Withheld")) : resolve(msg("Report delivered")),
      tone: isWithheld ? "warning" : "completed",
      occurredAt: report.updatedAt,
      timestampLabel: formatTs(formatter, report.updatedAt),
      subscriptionId: rule?.subscriptionId ?? null,
      botId: report.responsibleBotId,
      projectId,
      target: { kind: "automation", ruleId: report.ruleId },
      secondaryTarget: {
        kind: "conversation",
        conversationId: report.targetConversationId,
        presentation: "timeline",
      },
      gapWindowLabel: null,
      hasHistoryGap: false,
      gapReason: null,
      wakesModel: false,
    });
  }
  return entries;
}

function collectHostStatusEntries(
  physicalResource: ActivityPhysicalResourceInput | null | undefined,
  filter: ActivityFeedFilter | undefined,
  alertPreferences: ActivitySourceAlertPreferences | undefined,
  formatter: Intl.DateTimeFormat,
  resolve: MessageResolver,
): {
  readonly entries: ReadonlyArray<ActivityStreamEntry>;
  readonly hostStatus: ActivityHostStatusSummary | null;
} {
  if (!physicalResource) return { entries: [], hostStatus: null };
  const wait = physicalResource.waitSummary;
  const statusLabel =
    wait.status === "healthy"
      ? resolve(msg("Host healthy"))
      : wait.status === "constrained"
        ? resolve(msg("Host constrained"))
        : wait.status === "stale"
          ? resolve(msg("Host telemetry stale"))
          : resolve(msg("Host status unavailable"));
  const detailLabel =
    wait.status === "unavailable"
      ? null
      : physicalResource.telemetry.state === null
        ? wait.cpuUtilization === null
          ? null
          : resolve(
              msg("CPU utilization {percent}", {
                percent: `${Math.round(wait.cpuUtilization * 100)}%`,
              }),
            )
        : wait.cpuUtilization !== null
          ? resolve(
              msg("CPU {cpu}% · {processes} processes", {
                cpu: String(Math.round(wait.cpuUtilization * 100)),
                processes: String(wait.trackedProcessCount),
              }),
            )
          : resolve(
              msg("{processes} processes tracked", { processes: String(wait.trackedProcessCount) }),
            );
  const hostStatus: ActivityHostStatusSummary = { status: wait.status, statusLabel, detailLabel };

  if (
    filter?.botId !== undefined ||
    filter?.subscriptionId !== undefined ||
    !matchesSourceKindFilter(filter, "host_perception")
  ) {
    return { entries: [], hostStatus };
  }

  const admission = physicalResource.admission.state;
  const operationsById = new Map(
    (admission?.operations ?? []).map((operation) => [operation.operationId, operation]),
  );
  const entries: ActivityStreamEntry[] = (admission?.notices ?? []).map((notice) => {
    const occurredAt = formatInstantIso(notice.occurredAt);
    const meta = formatHostNoticeMeta(notice.kind, resolve);
    const workItemId = notice.operationId
      ? operationsById.get(notice.operationId)?.executionRef?.workItemId
      : undefined;
    return {
      id: `host-notice:${notice.noticeId}`,
      entryKind: "host_status",
      category: "environment",
      sourceKind: "host_perception",
      alertSourceId: "host_status",
      alertIntensity: resolveActivityAlertIntensity(alertPreferences, "host_status"),
      title: notice.summary,
      detail: null,
      sourceLabel: resolve(msg("Host status")),
      status: notice.kind,
      statusLabel: meta.label,
      tone: meta.tone,
      occurredAt,
      timestampLabel: formatTs(formatter, occurredAt),
      subscriptionId: null,
      botId: null,
      projectId: null,
      target: workItemId
        ? { kind: "background-work", filter: { workItemId: workItemId as never } }
        : null,
      secondaryTarget: null,
      gapWindowLabel: null,
      hasHistoryGap: false,
      gapReason: null,
      wakesModel: false,
    };
  });

  return { entries, hostStatus };
}

function buildActiveScopeLabel(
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

export function filterActivityFeedEntries(
  entries: ReadonlyArray<ActivityStreamEntry>,
  category: ActivityFeedCategory,
): ReadonlyArray<ActivityStreamEntry> {
  return category === "all" ? entries : entries.filter((entry) => entry.category === category);
}

export function projectActivityFeed(input: ProjectActivityFeedInput): ProjectedActivityFeed {
  const observationState = input.observationState ?? emptyObservationProjectionState;
  const resolve = input.resolve ?? m;
  const formatter = new Intl.DateTimeFormat(input.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const elapsedFormatter = new Intl.RelativeTimeFormat(input.locale, { style: "short" });

  const inProgress = collectInProgressItems(
    input.domainState,
    input.filter,
    formatter,
    elapsedFormatter,
    resolve,
    input.now,
  );
  const historyGaps = collectHistoryGapNotices(
    observationState,
    input.filter,
    input.alertPreferences,
    formatter,
    resolve,
  );
  const notificationFeed = buildObservationNotificationFeed(observationState, {
    ...(input.filter?.subscriptionId === undefined
      ? {}
      : { subscriptionId: input.filter.subscriptionId }),
    ...(input.filter?.projectId === undefined ? {} : { projectId: input.filter.projectId }),
    ...(input.filter?.botlessOnly === undefined ? {} : { botlessOnly: input.filter.botlessOnly }),
    statuses: [
      "pending",
      "delivered",
      "admitted",
      "denied_auth",
      "suppressed_quota",
      "suppressed_offline",
      "withheld_rule_paused",
    ],
  });
  const ctx: MapContext = {
    domainState: input.domainState,
    observationState,
    notificationFeedById: new Map(
      notificationFeed.map((notice) => [`obs-notification:${notice.deliveryId}`, notice]),
    ),
    gapBySubscriptionId: new Map(historyGaps.map((gap) => [gap.subscriptionId, gap])),
    reportsByDeliveryId: new Map(
      Object.values(input.domainState.automationReports).map((report) => [
        report.deliveryId,
        report,
      ]),
    ),
    filter: input.filter,
    alertPreferences: input.alertPreferences,
    formatter,
    resolve,
  };

  const baseFeed = activityFeedItems({
    domainState: input.domainState,
    observationState,
    ...(input.filter?.botId === undefined ? {} : { botId: input.filter.botId }),
    ...(input.filter?.projectId === undefined ? {} : { projectId: input.filter.projectId }),
    ...(input.filter?.subscriptionId === undefined
      ? {}
      : { subscriptionId: input.filter.subscriptionId }),
    resolve,
  });

  const coveredDeliveryIds = new Set<string>();
  const deliveredFacts = new Set<string>();
  const entries: ActivityStreamEntry[] = [];
  for (const item of baseFeed) {
    if (item.kind === "observation_execution") {
      coveredDeliveryIds.add(item.id.slice("obs-execution:".length));
    }
    const mapped = mapFeedItemToStreamEntry(item, ctx);
    if (!mapped) continue;
    entries.push(mapped);
    // Only suppress a raw fact when this filtered timeline actually contains
    // its exact, delivered event and source revision, not just the subscription.
    if (item.inboxNotification) deliveredFacts.add(item.inboxNotification.eventId);
  }
  entries.push(...collectStandaloneAutomationReports(coveredDeliveryIds, ctx));
  entries.push(
    ...collectWiredObservationFacts(
      observationState,
      input.filter,
      input.alertPreferences,
      formatter,
      resolve,
      deliveredFacts,
    ),
  );

  const { entries: hostEntries, hostStatus } = collectHostStatusEntries(
    input.physicalResource,
    input.filter,
    input.alertPreferences,
    formatter,
    resolve,
  );
  entries.push(...hostEntries);
  entries.sort(
    (left, right) =>
      right.occurredAt.localeCompare(left.occurredAt) || left.id.localeCompare(right.id),
  );

  return {
    inProgress,
    historyGaps,
    entries,
    hostStatus,
    alertSources: listActivityAlertSources(observationState, input.alertPreferences, resolve),
    activeScopeLabel: buildActiveScopeLabel(
      input.filter,
      input.domainState,
      observationState,
      resolve,
    ),
  };
}
