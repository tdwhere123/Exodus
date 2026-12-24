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
import { readHistoryPreview } from "~/domains/conversation/history/historyCitation";
import * as signals from "~/domains/conversation/history/historyNavigationSignals";
import { roomTimelineMessageKey as timelineRoomKey } from "~/domains/conversation/timeline/timelineState";

import {
  forkId,
  mainId,
  makeWorkspaceDomainState,
  roomConversationId,
  roomHistoryMessage,
  roomId,
  sampleForkReply,
} from "../conversationWorkspace.test-fixtures";
import { timelineWindow } from "../timeline/timeline.test-fixtures";

it("previews only a committed Room original with the matching source and revision", async () => {
  const message = roomHistoryMessage();
  const state = { ...makeWorkspaceDomainState(), roomMessages: { [message.messageId]: message } };
  const read = vi.fn();
  const target = {
    conversationId: roomConversationId,
    roomSeq: message.seq,
    sourceId: message.sourceId,
    revision: message.revision,
  };
  const signal = new AbortController().signal;
  expect(await readHistoryPreview(state, read, target, signal)).toMatchObject({
    original: { text: message.bodyText, author: "bot" },
  });
  expect(
    await readHistoryPreview(state, read, { ...target, revision: Revision.make(2) }, signal),
  ).toBeNull();
  expect(
    await readHistoryPreview(
      state,
      read,
      { ...target, sourceId: SourceId.make("different-source") },
      signal,
    ),
  ).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it("never substitutes a nearby Fork message or a different binding for the quoted turn", async () => {
  const state = makeWorkspaceDomainState();
  const { bindingId, turnItemId } = sampleForkReply;
  const link = { conversationId: forkId, bindingId, turnItemId };
  const read = async () =>
    timelineWindow([{ ...sampleForkReply, bindingId: BindingId.make("other") }, sampleForkReply], {
      conversationId: forkId,
    });
  const signal = new AbortController().signal;
  const preview = await readHistoryPreview(state, read, link, signal);
  expect(preview?.original.text).toBe(sampleForkReply.textPreview);
  expect(preview?.before).toBeUndefined();
  expect(await readHistoryPreview(state, read, { ...link, messageId: "other" }, signal)).toBeNull();
  expect(
    await readHistoryPreview(state, read, { ...link, conversationId: mainId }, signal),
  ).toBeNull();
});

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

it("resolves an unloaded historical Room citation by roomSeq when roomSeq < room.nextSeq", () => {
  const base = makeWorkspaceDomainState();
  const domainState = {
    ...base,
    rooms: {
      ...base.rooms,
      [roomId]: { ...base.rooms[roomId]!, nextSeq: PositiveInt.make(10) },
    },
  };
  // Room exists with nextSeq = 10, but roomMessages does not contain seq 1 (bounded global snapshot).
  expect(
    legacy.resolveHistoryJumpPlan({
      domainState,
      target: { conversationId: roomConversationId, roomSeq: PositiveInt.make(1) },
    }),
  ).toEqual({
    kind: "anchor",
    conversationId: roomConversationId,
    anchor: { roomMessageKey: signals.roomTimelineMessageKey(roomId, 1) },
  });
});

it("fetches an unloaded historical Room citation preview via readRoomHistory fallback", async () => {
  const domainState = makeWorkspaceDomainState();
  const original = roomHistoryMessage();
  const readRoomHistory = vi.fn(async () => ({
    roomId,
    nextSeq: PositiveInt.make(10),
    messages: [original],
    recipientDeliveries: [],
    hasOlder: true,
    hasNewer: true,
    oldestSeq: original.seq,
    newestSeq: original.seq,
  }));
  const preview = await readHistoryPreview(
    domainState,
    vi.fn(),
    { conversationId: roomConversationId, roomSeq: original.seq },
    new AbortController().signal,
    readRoomHistory,
  );
  expect(readRoomHistory).toHaveBeenCalledTimes(1);
  expect(preview?.original.text).toBe(original.bodyText);
});
