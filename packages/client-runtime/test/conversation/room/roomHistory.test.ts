import { RoomId } from "@exodus/contracts/protocol/identity";
import { RoomMessage } from "@exodus/contracts/conversation";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  mergeRoomHistoryIntoProjection,
  selectRoomTimelineMessages,
} from "../../../src/conversation/room/selectors.ts";
import { emptyDomainProjectionState } from "../../../src/protocol/projection/projectionReducer.ts";

const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);

describe("mergeRoomHistoryIntoProjection", () => {
  it("merges loaded Room history with newer live deltas in live mode and isolates anchored windows", () => {
    const room1 = RoomId.make("room-merge-1");
    const room2 = RoomId.make("room-merge-2");
    const t1 = "2026-11-21T00:00:00.000Z";
    const t2 = "2026-11-21T00:01:00.000Z";
    const olderMsg = decodeRoomMessage({
      messageId: "msg-old",
      roomId: room1,
      seq: 1,
      author: { kind: "user" },
      sourceId: "src-old",
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Old history",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });
    const staleFetched = decodeRoomMessage({
      messageId: "msg-live",
      roomId: room1,
      seq: 50,
      author: { kind: "user" },
      sourceId: "src-live",
      revision: 1,
      publicationStatus: "publishing",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Streaming...",
      nativeSource: null,
      createdAt: t2,
      updatedAt: t2,
    });
    const newerLive = decodeRoomMessage({
      ...staleFetched,
      revision: 2,
      publicationStatus: "committed",
      bodyText: "Committed live!",
    });
    const otherRoomMsg = decodeRoomMessage({
      messageId: "msg-other",
      roomId: room2,
      seq: 1,
      author: { kind: "user" },
      sourceId: "src-other",
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Other room",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });

    const baseState = {
      ...emptyDomainProjectionState,
      roomMessages: {
        [newerLive.messageId]: newerLive,
        [otherRoomMsg.messageId]: otherRoomMsg,
      },
    };

    const liveMerged = mergeRoomHistoryIntoProjection(baseState, room1, {
      messages: [olderMsg, staleFetched],
      recipientDeliveries: [],
      mode: "live",
    });
    expect(selectRoomTimelineMessages(liveMerged, room1).map((m) => [m.seq, m.bodyText])).toEqual([
      [1, "Old history"],
      [50, "Committed live!"],
    ]);
    expect(selectRoomTimelineMessages(liveMerged, room2).map((m) => m.messageId)).toEqual([
      "msg-other",
    ]);

    const anchoredMerged = mergeRoomHistoryIntoProjection(baseState, room1, {
      messages: [olderMsg],
      recipientDeliveries: [],
      mode: "anchored",
    });
    expect(selectRoomTimelineMessages(anchoredMerged, room1).map((m) => m.seq)).toEqual([1]);
    expect(selectRoomTimelineMessages(anchoredMerged, room2).map((m) => m.messageId)).toEqual([
      "msg-other",
    ]);
  });

  it("excludes out-of-window older projection messages in live mode to prevent silent history gaps", () => {
    const room1 = RoomId.make("room-gap-1");
    const t1 = "2026-11-21T00:00:00.000Z";
    const outOfWindowOld = decodeRoomMessage({
      messageId: "msg-old-5",
      roomId: room1,
      seq: 5,
      author: { kind: "user" },
      sourceId: "src-5",
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Old pending message",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });
    const windowStart = decodeRoomMessage({
      messageId: "msg-51",
      roomId: room1,
      seq: 51,
      author: { kind: "user" },
      sourceId: "src-51",
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Window start",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });
    const windowEnd = decodeRoomMessage({
      messageId: "msg-52",
      roomId: room1,
      seq: 52,
      author: { kind: "user" },
      sourceId: "src-52",
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Window end",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });
    const liveNew = decodeRoomMessage({
      messageId: "msg-53",
      roomId: room1,
      seq: 53,
      author: { kind: "user" },
      sourceId: "src-53",
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Live new message",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });
    const baseState = {
      ...emptyDomainProjectionState,
      roomMessages: {
        [outOfWindowOld.messageId]: outOfWindowOld,
        [liveNew.messageId]: liveNew,
      },
    };

    const merged = mergeRoomHistoryIntoProjection(baseState, room1, {
      messages: [windowStart, windowEnd],
      recipientDeliveries: [],
      mode: "live",
    });
    expect(selectRoomTimelineMessages(merged, room1).map((m) => m.seq)).toEqual([51, 52, 53]);

    // When the loaded window is empty (oldestSeq === null), live projection messages are preserved.
    const emptyWindowMerged = mergeRoomHistoryIntoProjection(baseState, room1, {
      messages: [],
      recipientDeliveries: [],
      mode: "live",
    });
    expect(selectRoomTimelineMessages(emptyWindowMerged, room1).map((m) => m.seq)).toEqual([5, 53]);
  });
});
