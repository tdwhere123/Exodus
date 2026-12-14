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
    const work = workId === undefined ? undefined : domain.workItems[workId];
    if (!work) return undefined;
    const origin = work.origin?.conversationId;
    const conversation = origin ? domain.conversations[origin] : undefined;
    const bot =
      item.botId !== null && item.botId === work.responsibleBotId
        ? domain.bots[item.botId]
        : undefined;
    const responsibleBot =
      bot && (bot.lifecycle === "active" || bot.lifecycle === "archived")
        ? { botId: bot.botId, name: bot.name, avatar: bot.avatar ?? null }
        : undefined;
    // The Room is context for grouping, never the identity shown in an individual badge.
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
        : JSON.stringify(["work", work.workItemId]),
      ...(label ? { label } : {}),
      ...(responsibleBot ? { responsibleBot } : {}),
    };
  }
  if (
    item.kind !== "observation_notification" ||
    (item.inboxObservationTarget?.sourceRevision === undefined &&
      item.inboxNotification === undefined) ||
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
