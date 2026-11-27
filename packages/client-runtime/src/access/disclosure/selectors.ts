import type { BotId, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { SourceDisclosureGrant } from "@exodus/contracts/automation";

export function selectDisclosureGrants(
  state: { readonly disclosureGrants: Readonly<Record<string, SourceDisclosureGrant>> },
  filter?: {
    readonly targetBotId?: BotId;
    readonly subscriptionId?: ObservationSubscriptionId;
    readonly includeRevoked?: boolean;
  },
): ReadonlyArray<SourceDisclosureGrant> {
  return Object.values(state.disclosureGrants)
    .filter(
      (disclosure) =>
        (filter?.includeRevoked === true || disclosure.revokedAt === null) &&
        (filter?.targetBotId === undefined || disclosure.targetBotId === filter.targetBotId) &&
        (filter?.subscriptionId === undefined ||
          disclosure.subscriptionId === filter.subscriptionId),
    )
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.disclosureId.localeCompare(right.disclosureId),
    );
}
