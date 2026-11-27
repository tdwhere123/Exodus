import type { ConversationId, PiModelSelection } from "@exodus/contracts/protocol/identity";
import type { ForkProjection } from "@exodus/contracts/conversation";

import { selectBotById } from "../../bot/identity/selectors.ts";
import type { DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

export function selectForkById(
  state: DomainProjectionState,
  forkConversationId: ConversationId,
): ForkProjection | null {
  return state.forks[forkConversationId] ?? null;
}

export function selectForksByOrigin(
  state: DomainProjectionState,
  originConversationId: ConversationId,
): ReadonlyArray<ForkProjection> {
  return Object.values(state.forks)
    .filter((fork) => fork.originConversationId === originConversationId)
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) ||
        left.forkConversationId.localeCompare(right.forkConversationId),
    );
}

export function selectForkEffectiveModel(
  state: DomainProjectionState,
  forkConversationId: ConversationId,
): PiModelSelection | null {
  const fork = selectForkById(state, forkConversationId);
  if (fork === null) return null;
  if (fork.modelOverride !== null) return fork.modelOverride;
  return selectBotById(state, fork.botId)?.defaultModel ?? null;
}
