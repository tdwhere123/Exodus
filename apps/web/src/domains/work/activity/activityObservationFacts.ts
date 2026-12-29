import { formatTs, matchesSourceKindFilter } from "./activityPresentation";
import {
  isBotlessSubscription,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import type { ObservationEvent, ObservationSubscription } from "@exodus/contracts/observation";
import type { ActivityFeedFilter } from "@exodus/contracts/protocol/resource-ref";
import { msg } from "gt-react";

import { readObservationFailure } from "~/domains/environment/observation/observationViewModel";
import type { MessageResolver } from "~/i18n/messages";
import {
  formatActivitySourceKindLabel,
  normalizeActivityAlertSourceId,
  resolveActivityAlertIntensity,
} from "./activityAlertPreferences";
import type { ActivitySourceAlertPreferences, ActivityStreamEntry } from "./activityTypes";

// Source identity is Host metadata. Payloads, summary titles and target keys
// can contain private content and are not reliable display names or statuses.
export function connectorUpdateTitle(source: string, resolve: MessageResolver) {
  switch (source) {
    case "pull_request":
      return resolve(msg("Pull request update"));
    case "issue":
      return resolve(msg("Issue update"));
    case "external.news":
      return resolve(msg("Feed update"));
    case "external.mail":
      return resolve(msg("Mail update"));
    case "external.calendar":
      return resolve(msg("Calendar update"));
    default:
      return undefined;
  }
}

export function collectWiredObservationFacts(
  observationState: ObservationProjectionState,
  filter: ActivityFeedFilter | undefined,
  alertPreferences: ActivitySourceAlertPreferences | undefined,
  formatter: Intl.DateTimeFormat,
  resolve: MessageResolver,
  deliveredFacts: ReadonlySet<string>,
): ReadonlyArray<ActivityStreamEntry> {
  const entries: ActivityStreamEntry[] = [];
  for (const event of Object.values(observationState.events)) {
    const subscription = observationState.subscriptions[event.subscriptionId];
    if (!subscription || deliveredFacts.has(event.eventId)) continue;
    // Admission notices already have their own host stream. Only user conditions belong here.
    const memoryTransition =
      (subscription.sourceKind === "builtin.host-perception" ||
        subscription.sourceKind === "host_perception") &&
      event.payload !== null &&
      typeof event.payload === "object" &&
      "kind" in event.payload &&
      (event.payload.kind === "memory_low" || event.payload.kind === "memory_recovered");
    if (
      !memoryTransition &&
      subscription.sourceKind !== "builtin.workspace-files" &&
      subscription.sourceKind !== "external.news"
    ) {
      continue;
    }
    if (
      filter?.subscriptionId !== undefined &&
      subscription.subscriptionId !== filter.subscriptionId
    ) {
      continue;
    }
    if (filter?.botId !== undefined && subscription.exclusiveBotId !== filter.botId) continue;
    if (filter?.projectId !== undefined && subscription.projectId !== filter.projectId) continue;
    if (filter?.botlessOnly === true && !isBotlessSubscription(subscription)) continue;
    if (!matchesSourceKindFilter(filter, subscription.sourceKind)) continue;
    const failure = readObservationFailure(event.payload);
    const alertSourceId = normalizeActivityAlertSourceId(subscription.sourceKind);
    entries.push(
      wiredFactEntry(
        event,
        subscription,
        failure,
        alertSourceId,
        alertPreferences,
        formatter,
        resolve,
      ),
    );
  }
  return entries;
}

function wiredFactEntry(
  event: ObservationEvent,
  subscription: ObservationSubscription,
  failure: ReturnType<typeof readObservationFailure>,
  alertSourceId: string,
  alertPreferences: ActivitySourceAlertPreferences | undefined,
  formatter: Intl.DateTimeFormat,
  resolve: MessageResolver,
): ActivityStreamEntry {
  return {
    id: `obs-fact:${event.eventId}`,
    entryKind: "environment_event",
    category: "environment",
    sourceKind: subscription.sourceKind,
    alertSourceId,
    alertIntensity: resolveActivityAlertIntensity(alertPreferences, alertSourceId),
    title: connectorUpdateTitle(alertSourceId, resolve) ?? event.summaryTitle,
    detail: failure?.reason && /^HTTP [45]\d{2}$/.test(failure.reason) ? failure.reason : null,
    sourceLabel: formatActivitySourceKindLabel(subscription.sourceKind, resolve),
    status: failure?.tag ?? "recorded",
    statusLabel:
      failure?.tag === "auth_failed"
        ? resolve(msg("Sign-in failed"))
        : failure?.tag === "rate_limited"
          ? resolve(msg("Rate limited"))
          : resolve(msg("Recorded")),
    tone:
      failure?.tag === "auth_failed"
        ? "error"
        : failure?.tag === "rate_limited"
          ? "warning"
          : "neutral",
    occurredAt: event.occurredAt,
    timestampLabel: formatTs(formatter, event.occurredAt),
    subscriptionId: subscription.subscriptionId,
    botId: subscription.exclusiveBotId,
    projectId: subscription.projectId,
    target: {
      kind: "observation",
      subscriptionId: subscription.subscriptionId,
      eventId: event.eventId,
      ...(subscription.sourceKind === "external.news"
        ? { sourceId: event.sourceRef.sourceId, sourceRevision: event.sourceRef.revision }
        : {}),
    },
    secondaryTarget: null,
    gapWindowLabel: null,
    hasHistoryGap: false,
    gapReason: null,
    wakesModel: false,
  };
}
