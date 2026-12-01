import {
  BindingId,
  PositiveInt,
  Revision,
  SourceId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

import { resolveHistoryJumpPlan } from "~/domains/conversation/history/historyNavigation";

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
    resolveHistoryJumpPlan({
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
    resolveHistoryJumpPlan({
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
    resolveHistoryJumpPlan({
      domainState,
      target: { conversationId: roomConversationId, roomSeq: message.seq, messageId: "other-msg" },
    }),
  ).toEqual({ kind: "unavailable" });
  expect(
    resolveHistoryJumpPlan({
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
      resolveHistoryJumpPlan({
        domainState,
        target: { conversationId: roomConversationId, messageId: message.messageId },
      }),
    ).toEqual({ kind: "unavailable" });
    expect(
      resolveHistoryJumpPlan({
        domainState,
        target: {
          conversationId: roomConversationId,
          roomSeq: message.seq,
          messageId: message.messageId,
        },
      }),
    ).toEqual({ kind: "unavailable" });
    expect(
      resolveHistoryJumpPlan({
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
      resolveHistoryJumpPlan({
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
  expect(resolveHistoryJumpPlan({ domainState, target })).toEqual({ kind: "unavailable" });
});
