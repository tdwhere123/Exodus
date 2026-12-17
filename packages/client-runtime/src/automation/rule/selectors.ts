import type { BotId, ObservationRuleId } from "@exodus/contracts/protocol/identity";
import type { AutomationGrant } from "@exodus/contracts/automation";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";

export function selectAutomationGrants(
  state: {
    readonly automationGrants: Readonly<Record<string, AutomationGrant>>;
    readonly rules: Readonly<Record<string, ObservationRule>>;
    readonly subscriptions: Readonly<Record<string, ObservationSubscription>>;
  },
  filter?: {
    readonly botId?: BotId;
    readonly includeRevoked?: boolean;
    readonly forRuleId?: ObservationRuleId | null;
  },
): ReadonlyArray<AutomationGrant> {
  const rule = filter?.forRuleId ? state.rules[filter.forRuleId] : undefined;
  const subscription = rule && state.subscriptions[rule.subscriptionId];
  return Object.values(state.automationGrants)
    .filter(
      (grant) =>
        (filter?.forRuleId === undefined ||
          grant.ceiling.sourceSelectors.some(
            (selector) =>
              selector.subscription === undefined ||
              (selector.subscription.ruleId === rule?.ruleId &&
                selector.subscription.subscriptionId === subscription?.subscriptionId &&
                selector.ownerKind === subscription.ownerKind &&
                (selector.ownerKind !== "project" || selector.projectId === subscription.ownerId) &&
                (selector.ownerKind !== "room" || selector.roomId === subscription.ownerId) &&
                (selector.ownerKind !== "bot_private" || selector.botId === subscription.ownerId) &&
                selector.subscription.targetKey === subscription.targetKey &&
                selector.subscription.filterDigest === subscription.filterDigest),
          )) &&
        (filter?.includeRevoked === true || grant.revokedAt === null) &&
        (filter?.botId === undefined || grant.botId === filter.botId),
    )
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.grantId.localeCompare(right.grantId),
    );
}
