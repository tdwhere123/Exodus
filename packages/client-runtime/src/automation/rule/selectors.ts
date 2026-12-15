import type { BotId, ObservationRuleId } from "@exodus/contracts/protocol/identity";
import type { AutomationGrant } from "@exodus/contracts/automation";

export function selectAutomationGrants(
  state: { readonly automationGrants: Readonly<Record<string, AutomationGrant>> },
  filter?: {
    readonly botId?: BotId;
    readonly includeRevoked?: boolean;
    readonly forRuleId?: ObservationRuleId | null;
  },
): ReadonlyArray<AutomationGrant> {
  return Object.values(state.automationGrants)
    .filter(
      (grant) =>
        (filter?.forRuleId === undefined ||
          grant.ceiling.sourceSelectors.some(
            (selector) =>
              selector.ownerKind !== "project" ||
              selector.subscription === undefined ||
              selector.subscription.ruleId === filter.forRuleId,
          )) &&
        (filter?.includeRevoked === true || grant.revokedAt === null) &&
        (filter?.botId === undefined || grant.botId === filter.botId),
    )
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.grantId.localeCompare(right.grantId),
    );
}
