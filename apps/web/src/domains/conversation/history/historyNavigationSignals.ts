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

export function subscribeConversationSearch(listener: () => void) {
  searchListeners.add(listener);
  return () => {
    searchListeners.delete(listener);
  };
}
