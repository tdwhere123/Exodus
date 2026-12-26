import { ConversationId } from "@exodus/contracts/protocol/identity";
import { RoomSendMessageCommand } from "@exodus/contracts/conversation";
import { expect, it } from "vite-plus/test";

import {
  buildComposerSendEnvelope,
  createDefaultQueueState,
} from "~/domains/interaction/composer/composerEnvelope";
import { CONV_ROOM, REQ_1, ROOM_ONE, ROOM_TARGET } from "./composer.test-fixtures";

it.each([
  { conversationId: CONV_ROOM, messageAnchor: "old-room-message", formal: true },
  { conversationId: CONV_ROOM, messageAnchor: undefined, formal: false },
  {
    conversationId: ConversationId.make("another-room"),
    messageAnchor: "old-room-message",
    formal: false,
  },
])(
  "preserves the excerpt and promotes only a same-Room message anchor ($formal)",
  ({ conversationId, messageAnchor, formal }) => {
    const result = buildComposerSendEnvelope({
      requestId: REQ_1,
      target: ROOM_TARGET,
      queueState: createDefaultQueueState(ROOM_TARGET),
      text: "Discuss this quotation",
      selection: {
        resource: { kind: "conversation", conversationId },
        label: "Earlier Room message",
        excerpt: "Selected words",
        ...(messageAnchor === undefined ? {} : { messageAnchor }),
      },
    });
    expect(result.kind).toBe("ready");
    if (result.kind !== "ready") return;
    expect(result.envelope.command).toBe(RoomSendMessageCommand);
    const payload = result.envelope.payload as {
      mentions?: readonly unknown[];
      composerContext: { records: readonly unknown[] };
    };
    expect(payload.composerContext.records).toEqual([
      expect.objectContaining({
        kind: "selection",
        payload: expect.objectContaining({ excerpt: "Selected words" }),
      }),
    ]);
    const expected = expect.objectContaining({
      messageRef: { roomId: ROOM_ONE, messageId: "old-room-message" },
    });
    if (formal) expect(payload.mentions).toContainEqual(expected);
    else expect(payload.mentions ?? []).not.toContainEqual(expected);
  },
);
