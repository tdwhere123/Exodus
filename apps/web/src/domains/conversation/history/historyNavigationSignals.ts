import { selectRoomTimelineMessages } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ConversationId, EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";

import type { HistoryLinkTarget } from "@exodus/shared/historyLinks";
import type { TimelineAnchorTarget } from "../timeline/timelineRowGrouping";

/** View-free bridge shared by the history consumers, timeline, and navigation entry points. */
export function roomTimelineMessageKey(roomId: RoomId, seq: number): string {
  return JSON.stringify([roomId, seq]);
}

interface PendingHistoryJump {
  readonly environmentId: EnvironmentId;
  readonly conversationId: ConversationId;
  readonly anchor: TimelineAnchorTarget;
  readonly intent?: "search-result" | "source-link";
  readonly returnTo?: HistoryLinkTarget;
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

let conversationSearchQuery = "";
let conversationSearchFocusRequest = 0;
const searchListeners = new Set<() => void>();

function notifySearchListeners() {
  for (const listener of searchListeners) listener();
}

export function readConversationSearchQuery(): string {
  return conversationSearchQuery;
}

export function publishConversationSearchQuery(query: string) {
  if (query === conversationSearchQuery) return;
  conversationSearchQuery = query;
  notifySearchListeners();
}

export function readConversationSearchFocusRequest(): number {
  return conversationSearchFocusRequest;
}

export function requestConversationSearchFocus() {
  conversationSearchFocusRequest += 1;
  notifySearchListeners();
}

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
    const room = domainState.rooms[conversation.roomId];
    const loadedAtSeq =
      roomSeq === undefined
        ? undefined
        : Object.values(domainState.roomMessages).find(
            (message) => message.roomId === conversation.roomId && message.seq === roomSeq,
          );
    const loadedById = messageId === undefined ? undefined : domainState.roomMessages[messageId];
    if (
      roomSeq !== undefined &&
      room !== undefined &&
      roomSeq < room.nextSeq &&
      loadedAtSeq === undefined &&
      loadedById === undefined
    ) {
      return {
        kind: "anchor",
        conversationId,
        anchor: { roomMessageKey: roomTimelineMessageKey(conversation.roomId, roomSeq) },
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

export function subscribeConversationSearch(listener: () => void) {
  searchListeners.add(listener);
  return () => {
    searchListeners.delete(listener);
  };
}
