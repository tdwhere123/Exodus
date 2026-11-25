import type { ProjectId } from "@exodus/contracts";
import type {
  BotId,
  ObservationCoverageMode,
  ObservationCursor,
  ObservationDelivery,
  ObservationEventId,
  ObservationRule,
  ObservationRuleId,
  ObservationSubscription,
  ObservationSubscriptionId,
  SourceRevisionRef,
} from "@exodus/contracts/exodus";

import type { ObservationProjectionState } from "./state.ts";

export type ObservationSubscriptionScope = "all" | "botless" | "project_scoped" | "bot_exclusive";
export type ObservationRuleLifecycle = "active" | "paused" | "detached";
export type ObservationSuppressionKind =
  | "suppressed_offline"
  | "suppressed_quota"
  | "suppressed_unauthorized";

export interface ObservationCursorHealthView {
  readonly subscriptionId: ObservationSubscriptionId;
  readonly cursor: ObservationCursor | null;
  readonly coverageMode: ObservationCoverageMode | "uninitialized";
  readonly hasHistoryGap: boolean;
  readonly gapReason: string | null;
  readonly isFullCatchup: boolean;
  readonly isLatestSnapshotOnly: boolean;
  readonly coveredFromAt: string | null;
  readonly coveredThroughAt: string | null;
  readonly lastSyncAt: string | null;
}

export interface ObservationGapSummary {
  readonly subscription: ObservationSubscription;
  readonly cursor: ObservationCursor;
  readonly gapReason: string;
}

export interface ObservationSubscriptionHealthSummary {
  readonly subscription: ObservationSubscription;
  readonly isBotless: boolean;
  readonly isProjectScoped: boolean;
  readonly cursorHealth: ObservationCursorHealthView;
  readonly ruleCounts: {
    readonly active: number;
    readonly paused: number;
    readonly detached: number;
    readonly total: number;
  };
  readonly deliveryCounts: {
    readonly notificationView: number;
    readonly botWake: number;
    readonly deterministicExecution: number;
    readonly suppressedOffline: number;
    readonly suppressedQuota: number;
    readonly suppressedUnauthorized: number;
  };
}

export interface ObservationRuleStatusSummary {
  readonly active: ReadonlyArray<ObservationRule>;
  readonly paused: ReadonlyArray<ObservationRule>;
  readonly detached: ReadonlyArray<ObservationRule>;
  readonly revoked: ReadonlyArray<ObservationRule>;
  readonly unbound: ReadonlyArray<ObservationRule>;
  readonly total: number;
}

export interface SuppressedObservationDeliveryView {
  readonly delivery: ObservationDelivery;
  readonly suppressionKind: ObservationSuppressionKind;
  readonly contractStatus: "suppressed_offline" | "suppressed_quota" | "denied_auth";
  readonly reason: string | null;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly ruleId: ObservationRuleId | null;
  readonly channel: ObservationDelivery["channel"];
  readonly eventIds: ReadonlyArray<ObservationEventId>;
  readonly sourceRefs: ReadonlyArray<SourceRevisionRef>;
  readonly updatedAt: string;
}

export interface SuppressedDeliveryBreakdown {
  readonly suppressedOffline: number;
  readonly suppressedQuota: number;
  readonly suppressedUnauthorized: number;
  readonly total: number;
}

export function isBotlessSubscription(subscription: ObservationSubscription): boolean {
  return subscription.exclusiveBotId === null && subscription.ownerKind !== "bot_private";
}

export function isProjectScopedSubscription(subscription: ObservationSubscription): boolean {
  return subscription.ownerKind === "project" || subscription.projectId !== null;
}

export function classifyObservationRuleLifecycle(
  status: ObservationRule["status"],
): ObservationRuleLifecycle {
  switch (status) {
    case "active":
      return "active";
    case "paused":
      return "paused";
    case "revoked":
    case "unbound":
      return "detached";
  }
}

export function classifySuppressedDelivery(
  status: ObservationDelivery["status"],
): ObservationSuppressionKind | null {
  switch (status) {
    case "suppressed_offline":
      return "suppressed_offline";
    case "suppressed_quota":
      return "suppressed_quota";
    case "denied_auth":
      return "suppressed_unauthorized";
    default:
      return null;
  }
}

function matchesSubscriptionScope(
  subscription: ObservationSubscription,
  scope: ObservationSubscriptionScope,
): boolean {
  switch (scope) {
    case "all":
      return true;
    case "botless":
      return isBotlessSubscription(subscription);
    case "project_scoped":
      return isProjectScopedSubscription(subscription);
    case "bot_exclusive":
      return subscription.exclusiveBotId !== null || subscription.ownerKind === "bot_private";
  }
}

export function selectObservationSubscriptions(
  state: ObservationProjectionState,
  filter?: {
    readonly scope?: ObservationSubscriptionScope;
    readonly sourceKind?: ObservationSubscription["sourceKind"];
    readonly status?: ObservationSubscription["status"];
    readonly projectId?: ProjectId;
    readonly botId?: BotId;
    readonly includeDeleted?: boolean;
  },
): ReadonlyArray<ObservationSubscription> {
  const scope = filter?.scope ?? "all";
  const includeDeleted = filter?.includeDeleted ?? filter?.status === "deleted";
  return Object.values(state.subscriptions)
    .filter(
      (sub) =>
        (includeDeleted || sub.status !== "deleted") &&
        matchesSubscriptionScope(sub, scope) &&
        (filter?.sourceKind === undefined || sub.sourceKind === filter.sourceKind) &&
        (filter?.status === undefined || sub.status === filter.status) &&
        (filter?.projectId === undefined || sub.projectId === filter.projectId) &&
        (filter?.botId === undefined ||
          sub.exclusiveBotId === filter.botId ||
          (sub.ownerKind === "bot_private" && sub.ownerId === filter.botId)),
    )
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.subscriptionId.localeCompare(right.subscriptionId),
    );
}

export function selectBotlessSubscriptions(
  state: ObservationProjectionState,
  options?: {
    readonly status?: ObservationSubscription["status"];
    readonly projectId?: ProjectId;
    readonly includeDeleted?: boolean;
  },
): ReadonlyArray<ObservationSubscription> {
  return selectObservationSubscriptions(state, { ...options, scope: "botless" });
}

export function selectProjectScopedSubscriptions(
  state: ObservationProjectionState,
  options?: {
    readonly status?: ObservationSubscription["status"];
    readonly projectId?: ProjectId;
    readonly botlessOnly?: boolean;
    readonly includeDeleted?: boolean;
  },
): ReadonlyArray<ObservationSubscription> {
  const subs = selectObservationSubscriptions(state, {
    ...(options?.status === undefined ? {} : { status: options.status }),
    ...(options?.projectId === undefined ? {} : { projectId: options.projectId }),
    ...(options?.includeDeleted === undefined ? {} : { includeDeleted: options.includeDeleted }),
    scope: "project_scoped",
  });
  return options?.botlessOnly ? subs.filter(isBotlessSubscription) : subs;
}

export function selectObservationCursorHealth(
  state: ObservationProjectionState,
  subscriptionId: ObservationSubscriptionId,
): ObservationCursorHealthView {
  const cursor = state.cursors[subscriptionId] ?? null;
  if (cursor === null) {
    return {
      subscriptionId,
      cursor: null,
      coverageMode: "uninitialized",
      hasHistoryGap: false,
      gapReason: null,
      isFullCatchup: false,
      isLatestSnapshotOnly: false,
      coveredFromAt: null,
      coveredThroughAt: null,
      lastSyncAt: null,
    };
  }
  const hasHistoryGap = cursor.coverageMode === "history_gap";
  return {
    subscriptionId,
    cursor,
    coverageMode: cursor.coverageMode,
    hasHistoryGap,
    gapReason: hasHistoryGap ? cursor.gapReason : null,
    isFullCatchup: cursor.coverageMode === "full_catchup",
    isLatestSnapshotOnly: cursor.coverageMode === "latest_snapshot",
    coveredFromAt: cursor.coveredFromAt,
    coveredThroughAt: cursor.coveredThroughAt,
    lastSyncAt: cursor.lastSyncAt,
  };
}

export function selectSubscriptionsWithHistoryGap(
  state: ObservationProjectionState,
  options?: {
    readonly scope?: ObservationSubscriptionScope;
    readonly projectId?: ProjectId;
    readonly includeDeleted?: boolean;
  },
): ReadonlyArray<ObservationGapSummary> {
  const result: ObservationGapSummary[] = [];
  for (const subscription of selectObservationSubscriptions(state, options)) {
    const cursor = state.cursors[subscription.subscriptionId];
    if (cursor?.coverageMode === "history_gap" && cursor.gapReason !== null) {
      result.push({ subscription, cursor, gapReason: cursor.gapReason });
    }
  }
  return result;
}

export function selectObservationRules(
  state: ObservationProjectionState,
  filter?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly responsibleBotId?: BotId;
    readonly executorKind?: ObservationRule["executorKind"];
    readonly status?: ObservationRule["status"] | ObservationRuleLifecycle;
  },
): ReadonlyArray<ObservationRule> {
  return Object.values(state.rules)
    .filter((rule) => {
      if (filter?.subscriptionId !== undefined && rule.subscriptionId !== filter.subscriptionId) {
        return false;
      }
      if (
        filter?.responsibleBotId !== undefined &&
        rule.responsibleBotId !== filter.responsibleBotId
      ) {
        return false;
      }
      if (filter?.executorKind !== undefined && rule.executorKind !== filter.executorKind) {
        return false;
      }
      if (filter?.status !== undefined) {
        return filter.status === "detached"
          ? classifyObservationRuleLifecycle(rule.status) === "detached"
          : rule.status === filter.status;
      }
      return true;
    })
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.ruleId.localeCompare(right.ruleId),
    );
}

export function selectObservationRuleStatusSummary(
  state: ObservationProjectionState,
  subscriptionId?: ObservationSubscriptionId,
): ObservationRuleStatusSummary {
  const rules = selectObservationRules(
    state,
    subscriptionId === undefined ? undefined : { subscriptionId },
  );
  const active: ObservationRule[] = [];
  const paused: ObservationRule[] = [];
  const detached: ObservationRule[] = [];
  const revoked: ObservationRule[] = [];
  const unbound: ObservationRule[] = [];
  for (const rule of rules) {
    switch (rule.status) {
      case "active":
        active.push(rule);
        break;
      case "paused":
        paused.push(rule);
        break;
      case "revoked":
        revoked.push(rule);
        detached.push(rule);
        break;
      case "unbound":
        unbound.push(rule);
        detached.push(rule);
        break;
    }
  }
  return { active, paused, detached, revoked, unbound, total: rules.length };
}

export function selectObservationDeliveriesByChannel(
  state: ObservationProjectionState,
  channel: ObservationDelivery["channel"],
  filter?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly ruleId?: ObservationRuleId | null;
    readonly status?: ObservationDelivery["status"];
  },
): ReadonlyArray<ObservationDelivery> {
  return Object.values(state.deliveries)
    .filter(
      (delivery) =>
        delivery.channel === channel &&
        (filter?.subscriptionId === undefined ||
          delivery.subscriptionId === filter.subscriptionId) &&
        (filter?.ruleId === undefined || delivery.ruleId === filter.ruleId) &&
        (filter?.status === undefined || delivery.status === filter.status),
    )
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        right.createdAt.localeCompare(left.createdAt) ||
        right.deliveryId.localeCompare(left.deliveryId),
    );
}

export function selectSuppressedObservationDeliveries(
  state: ObservationProjectionState,
  filter?: {
    readonly channel?: ObservationDelivery["channel"];
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly ruleId?: ObservationRuleId;
    readonly kind?: ObservationSuppressionKind | "denied_auth";
  },
): ReadonlyArray<SuppressedObservationDeliveryView> {
  const targetKind = filter?.kind === "denied_auth" ? "suppressed_unauthorized" : filter?.kind;
  const rows: SuppressedObservationDeliveryView[] = [];
  for (const delivery of Object.values(state.deliveries)) {
    const suppressionKind = classifySuppressedDelivery(delivery.status);
    if (suppressionKind === null) continue;
    if (targetKind !== undefined && suppressionKind !== targetKind) continue;
    if (filter?.channel !== undefined && delivery.channel !== filter.channel) continue;
    if (filter?.subscriptionId !== undefined && delivery.subscriptionId !== filter.subscriptionId) {
      continue;
    }
    if (filter?.ruleId !== undefined && delivery.ruleId !== filter.ruleId) continue;
    rows.push({
      delivery,
      suppressionKind,
      contractStatus: delivery.status as "suppressed_offline" | "suppressed_quota" | "denied_auth",
      reason: delivery.reason,
      subscriptionId: delivery.subscriptionId,
      ruleId: delivery.ruleId,
      channel: delivery.channel,
      eventIds: delivery.eventIds,
      sourceRefs: delivery.sourceRefs,
      updatedAt: delivery.updatedAt,
    });
  }
  return rows.sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) ||
      right.delivery.deliveryId.localeCompare(left.delivery.deliveryId),
  );
}

export function selectSuppressedDeliveryBreakdown(
  state: ObservationProjectionState,
  filter?: {
    readonly channel?: ObservationDelivery["channel"];
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly ruleId?: ObservationRuleId;
  },
): SuppressedDeliveryBreakdown {
  const suppressed = selectSuppressedObservationDeliveries(state, filter);
  let suppressedOffline = 0;
  let suppressedQuota = 0;
  let suppressedUnauthorized = 0;
  for (const item of suppressed) {
    switch (item.suppressionKind) {
      case "suppressed_offline":
        suppressedOffline += 1;
        break;
      case "suppressed_quota":
        suppressedQuota += 1;
        break;
      case "suppressed_unauthorized":
        suppressedUnauthorized += 1;
        break;
    }
  }
  return {
    suppressedOffline,
    suppressedQuota,
    suppressedUnauthorized,
    total: suppressed.length,
  };
}

export function selectObservationSubscriptionHealth(
  state: ObservationProjectionState,
  filter?: {
    readonly scope?: ObservationSubscriptionScope;
    readonly projectId?: ProjectId;
    readonly includeDeleted?: boolean;
  },
): ReadonlyArray<ObservationSubscriptionHealthSummary> {
  return selectObservationSubscriptions(state, filter).map((subscription) => {
    const ruleSummary = selectObservationRuleStatusSummary(state, subscription.subscriptionId);
    const deliveries = Object.values(state.deliveries).filter(
      (delivery) => delivery.subscriptionId === subscription.subscriptionId,
    );
    const suppressed = selectSuppressedDeliveryBreakdown(state, {
      subscriptionId: subscription.subscriptionId,
    });
    return {
      subscription,
      isBotless: isBotlessSubscription(subscription),
      isProjectScoped: isProjectScopedSubscription(subscription),
      cursorHealth: selectObservationCursorHealth(state, subscription.subscriptionId),
      ruleCounts: {
        active: ruleSummary.active.length,
        paused: ruleSummary.paused.length,
        detached: ruleSummary.detached.length,
        total: ruleSummary.total,
      },
      deliveryCounts: {
        notificationView: deliveries.filter((d) => d.channel === "notification_view").length,
        botWake: deliveries.filter((d) => d.channel === "bot_wake").length,
        deterministicExecution: deliveries.filter((d) => d.channel === "deterministic_execution")
          .length,
        suppressedOffline: suppressed.suppressedOffline,
        suppressedQuota: suppressed.suppressedQuota,
        suppressedUnauthorized: suppressed.suppressedUnauthorized,
      },
    };
  });
}
