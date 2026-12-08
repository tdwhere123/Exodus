import {
  BindingId,
  EnvironmentId,
  PositiveInt,
  Revision,
  SourceId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import * as legacy from "~/domains/conversation/history/historyNavigation";
import * as signals from "~/domains/conversation/history/historyNavigationSignals";
import { roomTimelineMessageKey as timelineRoomKey } from "~/domains/conversation/timeline/timelineState";

import {
  forkId,
  mainId,
  makeWorkspaceDomainState,
  roomConversationId,
  roomHistoryMessage,
  roomId,
} from "../conversationWorkspace.test-fixtures";

it("resolves a projected Room citation when roomSeq and messageId match a committed row", () => {
  const message = roomHistoryMessage();
  const domainState = {
    ...makeWorkspaceDomainState(),
    roomMessages: { [message.messageId]: message },
  };
  expect(
    legacy.resolveHistoryJumpPlan({
      domainState,
      target: {
        conversationId: roomConversationId,
        roomSeq: message.seq,
        messageId: message.messageId,
      },
    }),
  ).toEqual({
    kind: "anchor",
    conversationId: roomConversationId,
    anchor: { roomMessageKey: JSON.stringify([roomId, message.seq]) },
  });
  expect(
    legacy.resolveHistoryJumpPlan({
      domainState,
      target: { conversationId: roomConversationId, messageId: message.messageId },
    }),
  ).toEqual({
    kind: "anchor",
    conversationId: roomConversationId,
    anchor: { roomMessageKey: JSON.stringify([roomId, message.seq]) },
  });
});

it("rejects a Room citation whose roomSeq mismatches messageId or targets a missing sequence", () => {
  const message = roomHistoryMessage();
  const domainState = {
    ...makeWorkspaceDomainState(),
    roomMessages: { [message.messageId]: message },
  };
  expect(
    legacy.resolveHistoryJumpPlan({
      domainState,
      target: { conversationId: roomConversationId, roomSeq: message.seq, messageId: "other-msg" },
    }),
  ).toEqual({ kind: "unavailable" });
  expect(
    legacy.resolveHistoryJumpPlan({
      domainState,
      target: { conversationId: roomConversationId, roomSeq: PositiveInt.make(99) },
    }),
  ).toEqual({ kind: "unavailable" });
});

it.each(["publishing", "interrupted", "deleted"] as const)(
  "does not resolve a Room citation with %s publication status by roomSeq or messageId",
  (publicationStatus) => {
    const message = { ...roomHistoryMessage(), publicationStatus };
    const domainState = {
      ...makeWorkspaceDomainState(),
      roomMessages: { [message.messageId]: message },
    };
    expect(
      legacy.resolveHistoryJumpPlan({
        domainState,
        target: { conversationId: roomConversationId, messageId: message.messageId },
      }),
    ).toEqual({ kind: "unavailable" });
    expect(
      legacy.resolveHistoryJumpPlan({
        domainState,
        target: {
          conversationId: roomConversationId,
          roomSeq: message.seq,
          messageId: message.messageId,
        },
      }),
    ).toEqual({ kind: "unavailable" });
    expect(
      legacy.resolveHistoryJumpPlan({
        domainState,
        target: { conversationId: roomConversationId, roomSeq: message.seq },
      }),
    ).toEqual({ kind: "unavailable" });
  },
);

it.each([mainId, forkId, roomConversationId])(
  "opens %s directly when a citation supplies no locator",
  (conversationId) => {
    expect(
      legacy.resolveHistoryJumpPlan({
        domainState: makeWorkspaceDomainState(),
        target: { conversationId, revision: Revision.make(1) },
      }),
    ).toEqual({ kind: "open_conversation_only", conversationId });
  },
);

it.each([
  { conversationId: mainId, bindingId: BindingId.make("segment-without-item") },
  { conversationId: forkId, turnItemId: TurnItemId.make("item-without-segment") },
  { conversationId: mainId, roomSeq: PositiveInt.make(1) },
  { conversationId: roomConversationId, messageId: "unavailable-message" },
  { conversationId: roomConversationId, sourceId: SourceId.make("source-without-anchor") },
])("makes an unresolved citation unavailable ($conversationId)", (target) => {
  const domainState = makeWorkspaceDomainState();
  expect(legacy.resolveHistoryJumpPlan({ domainState, target })).toEqual({ kind: "unavailable" });
});

it("publishes and consumes a single pending jump through the legacy and public entries", () => {
  expect(legacy.enqueuePendingHistoryJump).toBe(signals.enqueuePendingHistoryJump);
  expect(timelineRoomKey).toBe(signals.roomTimelineMessageKey);
  const environmentId = EnvironmentId.make("env-history-signals");
  const jump = {
    environmentId,
    conversationId: roomConversationId,
    anchor: { roomMessageKey: signals.roomTimelineMessageKey(roomId, 3) },
    intent: "source-link" as const,
  };
  const notified = vi.fn();
  const unsubscribe = legacy.subscribePendingHistoryJump(notified);
  try {
    signals.enqueuePendingHistoryJump(jump);
    expect(legacy.readPendingHistoryJump(environmentId, roomConversationId)).toBe(jump);
    expect(legacy.readPendingHistoryJump(environmentId, mainId)).toBeNull();
    expect(signals.consumePendingHistoryJump({ ...jump })).toBe(false);
    expect(legacy.consumePendingHistoryJump(jump)).toBe(true);
    expect(signals.readPendingHistoryJump(environmentId, roomConversationId)).toBeNull();
    expect(notified).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    legacy.enqueuePendingHistoryJump(null);
  }
});

it("shares search query, focus requests, and subscriptions across both entries", () => {
  expect(legacy.publishConversationSearchQuery).toBe(signals.publishConversationSearchQuery);
  const originalQuery = legacy.readConversationSearchQuery();
  const originalFocus = legacy.readConversationSearchFocusRequest();
  const notified = vi.fn();
  const unsubscribe = legacy.subscribeConversationSearch(notified);
  try {
    const query = originalQuery + " shared signal test";
    signals.publishConversationSearchQuery(query);
    signals.publishConversationSearchQuery(query);
    expect(legacy.readConversationSearchQuery()).toBe(query);
    legacy.requestConversationSearchFocus();
    expect(signals.readConversationSearchFocusRequest()).toBe(originalFocus + 1);
    expect(notified).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    legacy.publishConversationSearchQuery(originalQuery);
  }
});
