import { selectRoomTimelineMessages } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";

import type { TimelineAnchorTarget } from "../timeline/timelineRowGrouping";
import { roomTimelineMessageKey } from "./historyNavigationSignals";

export {
  consumePendingHistoryJump,
  discardPendingHistoryJumpOutsideConversation,
  enqueuePendingHistoryJump,
  publishConversationSearchQuery,
  readConversationSearchFocusRequest,
  readConversationSearchQuery,
  readPendingHistoryJump,
  requestConversationSearchFocus,
  subscribeConversationSearch,
  subscribePendingHistoryJump,
} from "./historyNavigationSignals";

type HistoryJumpPlan =
  | { readonly kind: "unavailable" }
  | { readonly kind: "open_conversation_only"; readonly conversationId: ConversationId }
  | {
      readonly kind: "anchor";
      readonly conversationId: ConversationId;
      readonly anchor: TimelineAnchorTarget;
    };

export function resolveRoomCitation(domainState: DomainProjectionState, target: HistoryLinkTarget) {
  const conversation = domainState.conversations[target.conversationId];
  if (conversation?.kind !== "room" || (target.roomSeq === undefined && !target.messageId))
    return null;
  const messages = selectRoomTimelineMessages(domainState, conversation.roomId).filter(
    (message) => message.publicationStatus === "committed",
  );
  const index = messages.findIndex(
    (message) =>
      (target.roomSeq === undefined || message.seq === target.roomSeq) &&
      (target.messageId === undefined || message.messageId === target.messageId) &&
      (target.sourceId === undefined || message.sourceId === target.sourceId) &&
      (target.revision === undefined || message.revision === target.revision),
  );
  return index < 0 ? null : { messages, index };
}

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
    const location = resolveRoomCitation(domainState, target);
    const matched = location?.messages[location.index];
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
