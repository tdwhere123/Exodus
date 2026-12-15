import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import type {
  ProjectId,
  ObservationCorrelationId,
  ObservationDeliveryId,
  ObservationEventId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import type {
  ObservationCorrelation,
  ObservationCoverageMode,
  ObservationDelivery,
  ObservationEvent,
  ObservationSubscription,
} from "@exodus/contracts/observation";
import type { ObservationResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { SourceRevisionRef } from "@exodus/contracts/source";

import {
  isBotlessSubscription,
  selectObservationCursorHealth,
  selectObservationDeliveriesByChannel,
} from "../truth/selectors.ts";
import type { ObservationProjectionState } from "../truth/state.ts";

export interface ObservationCorrelationHintView {
  readonly correlationId: ObservationCorrelationId;
  readonly eventId: ObservationEventId;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly targetKind: ObservationCorrelation["targetKind"];
  readonly targetId: string;
  readonly summaryTitle: string;
  readonly occurredAt: string;
  readonly sourceRef: SourceRevisionRef;
  readonly createdAt: string;
  /** Correlations are non-authorizing navigation hints and never grant disclosure or execution rights. */
  readonly authority: "navigation_hint_only";
  readonly grantsDisclosure: false;
  readonly authorizesExecution: false;
}

export interface ObservationNotificationDeepLink {
  readonly target: ObservationResourceRef;
  readonly sourceRef: SourceRevisionRef;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly sourceKind: ObservationSubscription["sourceKind"] | null;
  readonly ownerKind: ObservationSubscription["ownerKind"] | null;
  readonly projectId: ProjectId | null;
  readonly requiresLiveAuthorizationCheck: true;
}

export interface ObservationNotificationFeedItem {
  readonly deliveryId: ObservationDeliveryId;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly status: ObservationDelivery["status"];
  readonly channel: "notification_view";
  readonly title: string;
  readonly occurredAt: string;
  readonly updatedAt: string;
  readonly coverageMode: ObservationCoverageMode | "uninitialized";
  readonly hasHistoryGap: boolean;
  readonly gapReason: string | null;
  readonly primarySourceRef: SourceRevisionRef | null;
  readonly sourceRefs: ReadonlyArray<SourceRevisionRef>;
  readonly eventIds: ReadonlyArray<ObservationEventId>;
  readonly deepLink: ObservationNotificationDeepLink | null;
  readonly additionalSourceLinks: ReadonlyArray<ObservationNotificationDeepLink>;
  readonly wakesModel: false;
}

export function selectRecentObservationEvents(
  state: ObservationProjectionState,
  options?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly projectId?: ProjectId;
    readonly botlessOnly?: boolean;
    readonly since?: string;
    readonly limit?: number;
  },
): ReadonlyArray<ObservationEvent> {
  const filtered = Object.values(state.events).filter((event) => {
    if (options?.subscriptionId !== undefined && event.subscriptionId !== options.subscriptionId) {
      return false;
    }
    if (options?.since !== undefined && event.occurredAt < options.since) {
      return false;
    }
    if (options?.projectId !== undefined || options?.botlessOnly) {
      const sub = state.subscriptions[event.subscriptionId];
      if (sub === undefined) return false;
      if (options.projectId !== undefined && sub.projectId !== options.projectId) return false;
      if (options.botlessOnly && !isBotlessSubscription(sub)) return false;
    }
    return true;
  });
  filtered.sort(
    (left, right) =>
      right.occurredAt.localeCompare(left.occurredAt) ||
      right.receivedAt.localeCompare(left.receivedAt) ||
      right.eventId.localeCompare(left.eventId),
  );
  return options?.limit !== undefined ? filtered.slice(0, Math.max(0, options.limit)) : filtered;
}

export function selectCorrelationsForEvent(
  state: ObservationProjectionState,
  eventId: ObservationEventId,
): ReadonlyArray<ObservationCorrelation> {
  return Object.values(state.correlations)
    .filter((correlation) => correlation.eventId === eventId)
    .sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) ||
        left.targetKind.localeCompare(right.targetKind) ||
        left.targetId.localeCompare(right.targetId) ||
        left.correlationId.localeCompare(right.correlationId),
    );
}

export function selectCorrelatedEventsForTarget(
  state: ObservationProjectionState,
  target: {
    readonly targetKind: ObservationCorrelation["targetKind"];
    readonly targetId: string;
  },
  options?: { readonly limit?: number },
): ReadonlyArray<ObservationCorrelationHintView> {
  const views: ObservationCorrelationHintView[] = [];
  for (const correlation of Object.values(state.correlations)) {
    if (correlation.targetKind !== target.targetKind || correlation.targetId !== target.targetId) {
      continue;
    }
    const event = state.events[correlation.eventId];
    if (event === undefined) continue;
    views.push({
      correlationId: correlation.correlationId,
      eventId: event.eventId,
      subscriptionId: event.subscriptionId,
      targetKind: correlation.targetKind,
      targetId: correlation.targetId,
      summaryTitle: event.summaryTitle,
      occurredAt: event.occurredAt,
      sourceRef: event.sourceRef,
      createdAt: correlation.createdAt,
      authority: "navigation_hint_only",
      grantsDisclosure: false,
      authorizesExecution: false,
    });
  }
  views.sort(
    (left, right) =>
      right.occurredAt.localeCompare(left.occurredAt) ||
      right.createdAt.localeCompare(left.createdAt) ||
      right.correlationId.localeCompare(right.correlationId),
  );
  return options?.limit !== undefined ? views.slice(0, Math.max(0, options.limit)) : views;
}

function buildDeepLink(
  sourceRef: SourceRevisionRef,
  subscriptionId: ObservationSubscriptionId,
  subscription: ObservationSubscription | undefined,
  eventId?: ObservationEventId,
): ObservationNotificationDeepLink {
  return {
    target: {
      kind: "observation",
      subscriptionId,
      sourceId: sourceRef.sourceId,
      ...(eventId === undefined ? {} : { eventId }),
    },
    sourceRef,
    subscriptionId,
    sourceKind: subscription?.sourceKind ?? null,
    ownerKind: subscription?.ownerKind ?? null,
    projectId: subscription?.projectId ?? null,
    requiresLiveAuthorizationCheck: true,
  };
}

function matchingEvent(
  state: ObservationProjectionState,
  delivery: ObservationDelivery,
  sourceRef: SourceRevisionRef,
): ObservationEvent | undefined {
  for (const eventId of delivery.eventIds) {
    const event = state.events[eventId];
    if (
      event &&
      event.eventId === eventId &&
      event.subscriptionId === delivery.subscriptionId &&
      event.sourceRef.sourceId === sourceRef.sourceId &&
      event.sourceRef.revision === sourceRef.revision
    )
      return event;
  }
  return undefined;
}

function notificationTitle(
  subscription: ObservationSubscription | undefined,
  delivery: ObservationDelivery,
  event: ObservationEvent | undefined,
  resolve: MFunctionType,
) {
  // A target can be a URL with a query secret. An external title can itself
  // be a body preview. Neither is a fallback for private, cold or stale events.
  if (
    !event ||
    !subscription ||
    subscription.subscriptionId !== delivery.subscriptionId ||
    subscription.ownerKind === "user_private" ||
    subscription.status === "revoked" ||
    subscription.status === "deleted" ||
    delivery.status !== "delivered" ||
    subscription.sourceKind.startsWith("external.") ||
    ["issue", "pull_request", "builtin.issue", "builtin.pull-request"].includes(
      subscription.sourceKind,
    )
  )
    return resolve(msg("Environment monitoring"));
  return event.summaryTitle;
}

export function buildObservationNotificationFeed(
  state: ObservationProjectionState,
  options?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly projectId?: ProjectId;
    readonly botlessOnly?: boolean;
    readonly statuses?: ReadonlyArray<ObservationDelivery["status"]>;
    readonly resolve?: MFunctionType;
    readonly limit?: number;
  },
): ReadonlyArray<ObservationNotificationFeedItem> {
  const allowedStatuses = new Set<ObservationDelivery["status"]>(
    options?.statuses ?? ["pending", "delivered", "admitted"],
  );
  const items: ObservationNotificationFeedItem[] = [];
  const channelFilter =
    options?.subscriptionId === undefined ? undefined : { subscriptionId: options.subscriptionId };

  for (const delivery of selectObservationDeliveriesByChannel(
    state,
    "notification_view",
    channelFilter,
  )) {
    if (!allowedStatuses.has(delivery.status)) continue;
    const subscription = state.subscriptions[delivery.subscriptionId];
    if (options?.projectId !== undefined && subscription?.projectId !== options.projectId) {
      continue;
    }
    if (
      options?.botlessOnly &&
      (subscription === undefined || !isBotlessSubscription(subscription))
    ) {
      continue;
    }

    let latestEvent: ObservationEvent | undefined;
    const cursorHealth = selectObservationCursorHealth(state, delivery.subscriptionId);
    const links: ObservationNotificationDeepLink[] = [];
    for (const ref of delivery.sourceRefs) {
      const event = matchingEvent(state, delivery, ref);
      if (
        event &&
        (!latestEvent ||
          event.occurredAt > latestEvent.occurredAt ||
          (event.occurredAt === latestEvent.occurredAt && event.eventId > latestEvent.eventId))
      ) {
        latestEvent = event;
      }
      links.push(buildDeepLink(ref, delivery.subscriptionId, subscription, event?.eventId));
    }
    const [primaryLink = null, ...additionalSourceLinks] = links;
    const title = notificationTitle(
      subscription,
      delivery,
      latestEvent,
      options?.resolve ?? mFallback,
    );

    items.push({
      deliveryId: delivery.deliveryId,
      subscriptionId: delivery.subscriptionId,
      status: delivery.status,
      channel: "notification_view",
      title,
      occurredAt: latestEvent?.occurredAt ?? delivery.createdAt,
      updatedAt: delivery.updatedAt,
      coverageMode: cursorHealth.coverageMode,
      hasHistoryGap: cursorHealth.hasHistoryGap,
      gapReason: cursorHealth.gapReason,
      primarySourceRef: primaryLink?.sourceRef ?? null,
      sourceRefs: delivery.sourceRefs,
      eventIds: delivery.eventIds,
      deepLink: primaryLink,
      additionalSourceLinks,
      wakesModel: false,
    });
  }

  items.sort(
    (left, right) =>
      right.occurredAt.localeCompare(left.occurredAt) ||
      right.updatedAt.localeCompare(left.updatedAt) ||
      right.deliveryId.localeCompare(left.deliveryId),
  );
  return options?.limit !== undefined ? items.slice(0, Math.max(0, options.limit)) : items;
}
