import { selectRoomTimelineMessages } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";

import { roomTimelineMessageKey, type TimelineAnchorTarget } from "../timeline/timelineState";

type HistoryJumpPlan =
  | { readonly kind: "unavailable" }
  | { readonly kind: "open_conversation_only"; readonly conversationId: ConversationId }
  | {
      readonly kind: "anchor";
      readonly conversationId: ConversationId;
      readonly anchor: TimelineAnchorTarget;
    };

export function resolveHistoryJumpPlan({
  target,
  domainState,
}: {
  readonly target: HistoryLinkTarget;
  readonly domainState: DomainProjectionState;
}): HistoryJumpPlan {
  const { conversationId, roomSeq, messageId, bindingId, turnItemId, sourceId } = target;
  const conversation = domainState.conversations[conversationId];
  if (!conversation) return { kind: "unavailable" };
  if (conversation.kind === "room") {
    const committedMessages = selectRoomTimelineMessages(domainState, conversation.roomId).filter(
      (message) => message.publicationStatus === "committed",
    );
    const matched =
      roomSeq !== undefined
        ? committedMessages.find(
            (message) =>
              message.seq === roomSeq &&
              (messageId === undefined || message.messageId === messageId),
          )
        : messageId !== undefined
          ? committedMessages.find((message) => message.messageId === messageId)
          : undefined;
    if (matched !== undefined) {
      return {
        kind: "anchor",
        conversationId,
        anchor: { roomMessageKey: roomTimelineMessageKey(conversation.roomId, matched.seq) },
      };
    }
  } else if (conversation.kind === "main" || conversation.kind === "fork") {
    if (bindingId && turnItemId) {
      return {
        kind: "anchor",
        conversationId,
        anchor: { bindingId, turnItemId },
      };
    }
  } else {
    return { kind: "unavailable" };
  }
  const hasLocator = [roomSeq, messageId, bindingId, turnItemId, sourceId].some(
    (value) => value !== undefined,
  );
  return hasLocator ? { kind: "unavailable" } : { kind: "open_conversation_only", conversationId };
}

interface PendingHistoryJump {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly anchor: TimelineAnchorTarget;
}

let pendingJump: PendingHistoryJump | null = null;
const listeners = new Set<() => void>();

export function readPendingHistoryJump(
  environmentId: EnvironmentId,
  conversationId: ConversationId,
): PendingHistoryJump | null {
  return pendingJump?.environmentId === environmentId &&
    pendingJump.conversationId === conversationId
    ? pendingJump
    : null;
}

export function enqueuePendingHistoryJump(jump: PendingHistoryJump | null) {
  pendingJump = jump;
  for (const listener of listeners) listener();
}

export function consumePendingHistoryJump(jump: PendingHistoryJump): boolean {
  if (pendingJump !== jump) return false;
  enqueuePendingHistoryJump(null);
  return true;
}

export function discardPendingHistoryJumpOutsideConversation(
  conversationId: ConversationId | null,
) {
  if (pendingJump && pendingJump.conversationId !== conversationId) {
    enqueuePendingHistoryJump(null);
  }
}

export function subscribePendingHistoryJump(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
