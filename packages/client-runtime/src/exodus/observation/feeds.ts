import type { EnvironmentAuthorizationError, ProjectId } from "@exodus/contracts";
import {
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  type DeepLinkResolution,
  type InternalFault,
  type MilestoneDeepLinkOpenRequest,
  type ObservationCorrelation,
  type ObservationCorrelationId,
  type ObservationCoverageMode,
  type ObservationDelivery,
  type ObservationDeliveryId,
  type ObservationEvent,
  type ObservationEventId,
  type ObservationSubscription,
  type ObservationSubscriptionId,
  type SourceId,
  type SourceRevisionRef,
} from "@exodus/contracts/exodus";
import type * as Effect from "effect/Effect";

import {
  isBotlessSubscription,
  selectObservationCursorHealth,
  selectObservationDeliveriesByChannel,
} from "./selectors.ts";
import type { ObservationProjectionState } from "./state.ts";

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
  readonly target: { readonly kind: "source"; readonly sourceId: SourceId };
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
): ObservationNotificationDeepLink {
  return {
    target: { kind: "source", sourceId: sourceRef.sourceId },
    sourceRef,
    subscriptionId,
    sourceKind: subscription?.sourceKind ?? null,
    ownerKind: subscription?.ownerKind ?? null,
    projectId: subscription?.projectId ?? null,
    requiresLiveAuthorizationCheck: true,
  };
}

function latestEventForDelivery(
  state: ObservationProjectionState,
  delivery: ObservationDelivery,
): ObservationEvent | undefined {
  let latest: ObservationEvent | undefined;
  for (const eventId of delivery.eventIds) {
    const candidate = state.events[eventId];
    if (candidate === undefined) continue;
    if (
      latest === undefined ||
      candidate.occurredAt > latest.occurredAt ||
      (candidate.occurredAt === latest.occurredAt && candidate.eventId > latest.eventId)
    ) {
      latest = candidate;
    }
  }
  return latest;
}

export function buildObservationNotificationFeed(
  state: ObservationProjectionState,
  options?: {
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly projectId?: ProjectId;
    readonly botlessOnly?: boolean;
    readonly statuses?: ReadonlyArray<ObservationDelivery["status"]>;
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

    const latestEvent = latestEventForDelivery(state, delivery);
    const cursorHealth = selectObservationCursorHealth(state, delivery.subscriptionId);
    const links = delivery.sourceRefs.map((ref) =>
      buildDeepLink(ref, delivery.subscriptionId, subscription),
    );
    const [primaryLink = null, ...additionalSourceLinks] = links;
    // Never forward raw webhook/event payload bodies into notification items.
    const title = latestEvent?.summaryTitle ?? subscription?.targetKey ?? "Observation update";

    items.push({
      deliveryId: delivery.deliveryId,
      subscriptionId: delivery.subscriptionId,
      status: delivery.status,
      channel: "notification_view",
      title,
      occurredAt: latestEvent?.occurredAt ?? delivery.createdAt,
      updatedAt: delivery.updatedAt,
      coverageMode: cursorHealth.coverageMode,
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

export type MilestoneDeepLinkRpcFailure = EnvironmentAuthorizationError | InternalFault;

export interface MilestoneDeepLinkTransport<E = MilestoneDeepLinkRpcFailure> {
  readonly open: (
    request: MilestoneDeepLinkOpenRequest,
  ) => Effect.Effect<DeepLinkResolution, E>;
}

export function createMilestoneDeepLinkInvoker<E = MilestoneDeepLinkRpcFailure>(
  request: <Req, Res>(method: string, payload: Req) => Effect.Effect<Res, E>,
): MilestoneDeepLinkTransport<E> {
  return {
    open: (payload) => request(EXODUS_MILESTONE_DEEP_LINK_METHODS.open, payload),
  };
}
