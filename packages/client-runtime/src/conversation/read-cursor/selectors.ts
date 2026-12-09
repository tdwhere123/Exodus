import type {
  ConversationKind,
  ConversationReadAnchor,
  ConversationReadState,
} from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";

import type { DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

function isReadableConversationState(
  state: DomainProjectionState,
  readState: ConversationReadState,
): boolean {
  const conversation = state.conversations[readState.conversationId];
  if (conversation !== undefined && conversation.kind !== "room") {
    const bot = state.bots[conversation.botId];
    if (bot !== undefined && bot.lifecycle !== "active") {
      return false;
    }
  }
  const fork = state.forks[readState.conversationId];
  if (fork !== undefined) {
    if (fork.status !== "active") {
      return false;
    }
    const bot = state.bots[fork.botId];
    if (bot !== undefined && bot.lifecycle !== "active") {
      return false;
    }
  }
  return true;
}

export function selectConversationReadState(
  state: DomainProjectionState,
  conversationId: ConversationId,
): ConversationReadState | null {
  return state.conversationReadStates[conversationId] ?? null;
}

export function selectConversationReadCursor(
  state: DomainProjectionState,
  conversationId: ConversationId,
): ConversationReadAnchor | null {
  return selectConversationReadState(state, conversationId)?.cursor ?? null;
}

export function selectConversationUnreadCount(
  state: DomainProjectionState,
  conversationId: ConversationId,
): number {
  return selectConversationReadState(state, conversationId)?.unreadCount ?? 0;
}

export function selectConversationFirstUnreadAnchor(
  state: DomainProjectionState,
  conversationId: ConversationId,
): ConversationReadAnchor | null {
  return selectConversationReadState(state, conversationId)?.firstUnreadAnchor ?? null;
}

export function selectUnreadConversationStates(
  state: DomainProjectionState,
): ReadonlyArray<ConversationReadState> {
  return Object.values(state.conversationReadStates)
    .filter(
      (readState) => readState.unreadCount > 0 && isReadableConversationState(state, readState),
    )
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) ||
        left.conversationId.localeCompare(right.conversationId),
    );
}

export function selectTotalUnreadCount(
  state: DomainProjectionState,
  conversationKind?: ConversationKind,
): number {
  let total = 0;
  for (const readState of Object.values(state.conversationReadStates)) {
    if (!isReadableConversationState(state, readState)) {
      continue;
    }
    if (conversationKind !== undefined && readState.conversationKind !== conversationKind) {
      continue;
    }
    total += readState.unreadCount;
  }
  return total;
}
