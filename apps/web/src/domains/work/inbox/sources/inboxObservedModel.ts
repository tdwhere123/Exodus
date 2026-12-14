import type { ObservationProjectionState } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ActivityFeedItem } from "@exodus/client-runtime/work";
import {
  GMAIL_OBSERVATION_SOURCE_KIND,
  gmailConfigFromRecord,
} from "@exodus/contracts/observation";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { InboxObservedSource } from "../inboxTypes";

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
    const origin = workId === undefined ? undefined : domain.workItems[workId]?.origin;
    const conversation = origin?.conversationId
      ? domain.conversations[origin.conversationId]
      : undefined;
    if (!conversation) return undefined;
    const label =
      conversation.kind === "room"
        ? domain.rooms[conversation.roomId]?.name
        : domain.bots[conversation.botId]?.name;
    return {
      kind: "bot",
      scope: JSON.stringify(["conversation", conversation.conversationId]),
      ...(label ? { label } : {}),
    };
  }
  if (
    item.kind !== "observation_notification" ||
    item.inboxNotification === undefined ||
    item.subscriptionId === null
  )
    return undefined;
  const subscription = observation.subscriptions[item.subscriptionId];
  if (!subscription || subscription.status === "deleted" || subscription.status === "revoked")
    return undefined;
  if (subscription.sourceKind === GMAIL_OBSERVATION_SOURCE_KIND) {
    const account = gmailConfigFromRecord(subscription);
    // These keys are only used in memory. Do not turn an internal ID, sender filter or email into a label.
    return account &&
      subscription.ownerKind === "user_private" &&
      subscription.projectId === null &&
      subscription.exclusiveBotId === null
      ? {
          kind: "gmail",
          scope: JSON.stringify(["account", account.accountId, subscription.credentialScopeKey]),
        }
      : undefined;
  }
  if (subscription.sourceKind === "external.news") {
    const label = feedHostLabel(subscription.targetKey);
    return {
      kind: "rss",
      scope: JSON.stringify(["subscription", subscription.subscriptionId]),
      ...(label ? { label } : {}),
    };
  }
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
