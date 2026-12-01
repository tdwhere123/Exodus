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
  const { conversationId } = target;
  const conversation = domainState.conversations[conversationId];
  if (!conversation) return { kind: "unavailable" };
  if (conversation.kind === "room") {
    const seq =
      target.roomSeq ??
      (target.messageId === undefined
        ? undefined
        : selectRoomTimelineMessages(domainState, conversation.roomId).find(
            (message) =>
              message.messageId === target.messageId && message.publicationStatus !== "deleted",
          )?.seq);
    if (seq !== undefined) {
      return {
        kind: "anchor",
        conversationId,
        anchor: { roomMessageKey: roomTimelineMessageKey(conversation.roomId, seq) },
      };
    }
  } else if (conversation.kind === "main" || conversation.kind === "fork") {
    if (target.bindingId && target.turnItemId) {
      return {
        kind: "anchor",
        conversationId,
        anchor: { bindingId: target.bindingId, turnItemId: target.turnItemId },
      };
    }
  } else {
    return { kind: "unavailable" };
  }
  return { kind: "open_conversation_only", conversationId };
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

export function subscribePendingHistoryJump(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
