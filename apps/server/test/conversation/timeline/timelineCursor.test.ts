import { describe, expect, it } from "@effect/vitest";
import {
  BindingId,
  ConversationId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";

import {
  decodeTimelineWindowCursor,
  encodeTimelineWindowCursor,
} from "../../../src/conversation/timeline/timelineCursor.ts";

describe("Timeline window cursor codec", () => {
  it("round-trips a timeline window position", () => {
    const cursor = encodeTimelineWindowCursor({
      conversationId: ConversationId.make("conv-main"),
      snapshotVersion: 42,
      displayOrder: 5,
      bindingId: BindingId.make("bind-1"),
      threadId: ThreadId.make("thread-1"),
      turnItemId: TurnItemId.make("item-5"),
    });

    expect(decodeTimelineWindowCursor(cursor)).toEqual({
      v: 1,
      conversationId: "conv-main",
      snapshotVersion: 42,
      displayOrder: 5,
      bindingId: "bind-1",
      threadId: "thread-1",
      turnItemId: "item-5",
    });
  });

  it("rejects malformed cursors", () => {
    expect(decodeTimelineWindowCursor("not-valid-base64")).toBeNull();
    expect(decodeTimelineWindowCursor("")).toBeNull();
  });
});
