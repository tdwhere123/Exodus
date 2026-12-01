import { BindingId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

import { resolveHistoryJumpPlan } from "~/domains/conversation/history/historyNavigation";

import {
  mainId,
  makeWorkspaceDomainState,
  roomConversationId,
  roomHistoryMessage,
  roomId,
} from "../conversationWorkspace.test-fixtures";

it("resolves a projected Room message ID to its committed sequence", () => {
  const message = roomHistoryMessage();
  const domainState = {
    ...makeWorkspaceDomainState(),
    roomMessages: { [message.messageId]: message },
  };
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

it("opens the conversation alone when a citation has no usable anchor", () => {
  const domainState = makeWorkspaceDomainState();
  expect(
    resolveHistoryJumpPlan({
      domainState,
      target: { conversationId: mainId, bindingId: BindingId.make("segment-without-item") },
    }),
  ).toEqual({ kind: "open_conversation_only", conversationId: mainId });
  expect(
    resolveHistoryJumpPlan({
      domainState,
      target: { conversationId: roomConversationId, messageId: "unavailable-message" },
    }),
  ).toEqual({ kind: "open_conversation_only", conversationId: roomConversationId });
});
