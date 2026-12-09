import type { BotId } from "@exodus/contracts/protocol/identity";
import type { AutomationGrant } from "@exodus/contracts/automation";

export function selectAutomationGrants(
  state: { readonly automationGrants: Readonly<Record<string, AutomationGrant>> },
  filter?: { readonly botId?: BotId; readonly includeRevoked?: boolean },
): ReadonlyArray<AutomationGrant> {
  return Object.values(state.automationGrants)
    .filter(
      (grant) =>
        (filter?.includeRevoked === true || grant.revokedAt === null) &&
        (filter?.botId === undefined || grant.botId === filter.botId),
    )
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.grantId.localeCompare(right.grantId),
    );
}
