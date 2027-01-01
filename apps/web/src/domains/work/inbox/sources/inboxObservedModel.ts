import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ActivityFeedItem } from "@exodus/client-runtime/work";
import {
  GMAIL_OBSERVATION_SOURCE_KIND,
  gmailConfigFromRecord,
  imapConfigFromRecord,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import type {
  BotId,
  ConversationId,
  ProjectId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  readStoredCalendarRecord,
  sha256Hex,
} from "../../automation/sources/subscriptionRegistryWire";
import type { InboxObservedSource } from "../inboxTypes";
import { hasExactObservation } from "./inboxSourceAccess";

function calendarAccess(
  subscription: ObservationSubscription,
): InboxObservedSource["calendarAccess"] {
  const stored = readStoredCalendarRecord(subscription.filterDigest);
  if (!stored) return undefined;
  const { record, marker } = stored;
  const target = subscription.targetKey;
  if (record.access === "google") {
    if (marker === "calendar:v1:")
      return /^google:[^/]+\/[^/]+$/.test(target) ? "google" : undefined;
    if (typeof record.accountId !== "string" || !record.accountId) return undefined;
    return target === record.accountId ||
      target === `google:${record.accountId}/${record.calendarId ?? "primary"}`
      ? "google"
      : undefined;
  }
  if (!feedHostLabel(target)) return undefined;
  if (record.access === "caldav" && (marker === "calendar:v1:" || record.calendarUrl === target))
    return "caldav";
  if (record.access === "ics" && (marker === "calendar:v1:" || record.feedUrl === target))
    return "ics";
  return undefined;
}

function feedHostLabel(target: string): string | undefined {
  try {
    const url = new URL(target);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      ? url.hostname
      : undefined;
  } catch {
    return undefined;
  }
}

/** Hot deliveries and authorized historical receipts use the same card identity. */
export function workResultInboxSource(
  domain: DomainProjectionState,
  workItemId: WorkItemId,
  originConversationId: ConversationId | null,
  responsibleBotId: BotId | null,
): InboxObservedSource {
  const conversation = originConversationId
    ? domain.conversations[originConversationId]
    : undefined;
  const bot = responsibleBotId === null ? undefined : domain.bots[responsibleBotId];
  const responsibleBot =
    bot && (bot.lifecycle === "active" || bot.lifecycle === "archived")
      ? { botId: bot.botId, name: bot.name, avatar: bot.avatar ?? null }
      : undefined;
  // Room is the grouping context, never the identity shown in an individual badge.
  const label =
    conversation?.kind === "room"
      ? domain.rooms[conversation.roomId]?.name
      : conversation
        ? domain.bots[conversation.botId]?.name
        : responsibleBot?.name;
  return {
    kind: "bot",
    scope: conversation
      ? JSON.stringify(["conversation", conversation.conversationId])
      : JSON.stringify(["work", workItemId]),
    ...(label ? { label } : {}),
    ...(responsibleBot ? { responsibleBot } : {}),
  };
}

/** Only turn an exact, delivered observation or a live-conversation result into an ordinary card. */
export function observedInboxSource(
  item: ActivityFeedItem,
  domain: DomainProjectionState,
  observation: ObservationProjectionState,
  projectNames?: ReadonlyMap<ProjectId, string>,
): InboxObservedSource | undefined {
  if (
    item.kind === "work_delivery" &&
    item.status === "result_published" &&
    item.target.kind === "background-work"
  ) {
    const workId = item.target.filter.workItemId;
    const work = workId === undefined ? undefined : domain.workItems[workId];
    if (!work) return undefined;
    return workResultInboxSource(
      domain,
      work.workItemId,
      work.origin?.conversationId ?? null,
      item.botId === work.responsibleBotId ? item.botId : null,
    );
  }
  if (
    item.kind !== "observation_notification" ||
    item.status !== "delivered" ||
    (item.inboxObservationTarget?.sourceRevision === undefined &&
      item.inboxNotification === undefined) ||
    item.subscriptionId === null
  )
    return undefined;
  const subscription = observation.subscriptions[item.subscriptionId];
  if (!subscription || subscription.subscriptionId !== item.subscriptionId) return undefined;
  const target = item.inboxObservationTarget;
  if (target && (target.subscriptionId !== item.subscriptionId || !hasExactObservation(item)))
    return undefined;

  // The host/session is already a keyed boundary at ConnectedInboxHost. No filter,
  // display name, URL or secret reference is a rendered label or a React key.
  return subscriptionSource(subscription, projectNames);
}

export function subscriptionSource(
  subscription: ObservationSubscription,
  projectNames?: ReadonlyMap<ProjectId, string>,
): InboxObservedSource | undefined {
  if (subscription.status === "deleted" || subscription.status === "revoked") return undefined;
  const scope = JSON.stringify(["subscription", subscription.subscriptionId]);
  if (subscription.sourceKind === GMAIL_OBSERVATION_SOURCE_KIND) {
    if (
      subscription.ownerKind !== "user_private" ||
      subscription.projectId !== null ||
      subscription.exclusiveBotId !== null
    )
      return undefined;
    const gmail = gmailConfigFromRecord(subscription);
    const account = gmail ?? imapConfigFromRecord(subscription);
    if (!account) return undefined;
    // Gmail filters share one authorized account. IMAP folders are distinct subscriptions.
    return {
      kind: gmail ? "gmail" : "imap",
      scope: sha256Hex(
        JSON.stringify([
          account.accountId,
          subscription.credentialScopeKey,
          gmail ? null : subscription.subscriptionId,
        ]),
      ),
    };
  }
  if (subscription.sourceKind === "external.calendar") {
    const access = calendarAccess(subscription);
    return { kind: "calendar", scope, ...(access ? { calendarAccess: access } : {}) };
  }
  if (subscription.sourceKind === "external.news") {
    const label = feedHostLabel(subscription.targetKey);
    return { kind: "rss", scope, ...(label ? { label } : {}) };
  }
  if (subscription.sourceKind === "builtin.issue" || subscription.sourceKind === "issue")
    return { kind: "issue", scope };
  if (
    subscription.sourceKind === "builtin.pull-request" ||
    subscription.sourceKind === "pull_request"
  )
    return { kind: "pull-request", scope };
  // An account/profile, tool registration or unknown connector is not a machine signal.
  if (
    !subscription.sourceKind.startsWith("builtin.") &&
    !["schedule", "webhook", "workflow", "host_perception"].includes(subscription.sourceKind)
  )
    return undefined;
  const projectId = subscription.ownerKind === "project" ? subscription.projectId : null;
  const label = projectId === null ? undefined : projectNames?.get(projectId);
  return {
    kind: "environment",
    scope:
      projectId === null
        ? JSON.stringify(["subscription", subscription.subscriptionId])
        : JSON.stringify(["project", projectId]),
    ...(label ? { label } : {}),
  };
}
