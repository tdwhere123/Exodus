import {
  makeConversationMarkAllReadEnvelope,
  makeConversationMarkReadEnvelope,
} from "@exodus/client-runtime/conversation";
import { RoomMessage } from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import { ReceiptId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  createViewportReadCursorController,
  deriveViewportReadTarget,
} from "~/domains/conversation/timeline/readCursorController";
import {
  conversationId,
  createdAt,
  firstBinding,
  readState,
  timelineItem,
} from "./timeline.test-fixtures";
import {
  roomReadAheadGap,
  roomReadAnchor,
  timelineReadAnchor,
} from "~/domains/conversation/timeline/timelineState";

const older = timelineReadAnchor(timelineItem("older", 1))!;
const newest = timelineReadAnchor(timelineItem("latest", 2))!;
const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);

function receipt(envelope: CommandEnvelope): CommandReceipt {
  const base = {
    requestId: envelope.requestId,
    receiptId: ReceiptId.make("receipt"),
    createdAt,
  };
  if (envelope.command === "conversation.markRead") {
    return {
      ...base,
      command: envelope.command,
      outcome: {
        kind: "success",
        value: { readState: readState({ cursor: envelope.payload.anchor }), advanced: true },
      },
    };
  }
  if (envelope.command === "conversation.markAllRead") {
    return {
      ...base,
      command: envelope.command,
      outcome: {
        kind: "success",
        value: { updatedStates: [readState({ cursor: newest })], advancedCount: 1 },
      },
    };
  }
  throw new Error("Unexpected command");
}

function setup(
  overrides: Partial<
    NonNullable<Parameters<ReturnType<typeof createViewportReadCursorController>["update"]>[0]>
  > = {},
) {
  let documentVisible = true;
  let latestInViewport = true;
  const dispatch = vi.fn(async (envelope: CommandEnvelope) => receipt(envelope));
  const controller = createViewportReadCursorController(conversationId, {
    isDocumentVisible: () => documentVisible,
  });
  const input = {
    visible: true,
    isViewingHistory: false,
    latest: newest,
    committed: older,
    canAdvanceCommitted: true,
    isLatestInViewport: () => latestInViewport,
    requestId: () => "test-request",
    dispatch,
    ...overrides,
  };
  controller.update(input);
  return {
    controller,
    dispatch,
    input,
    setDocumentVisible(value: boolean) {
      documentVisible = value;
      controller.refresh();
    },
    setLatestInViewport(value: boolean) {
      latestInViewport = value;
      controller.refresh();
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
afterEach(() => vi.useRealTimers());

it("dispatches the canonical envelope only after one continuous second in the latest viewport", async () => {
  const { dispatch } = setup();
  await vi.advanceTimersByTimeAsync(999);
  expect(dispatch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    makeConversationMarkReadEnvelope({
      requestId: "test-request",
      conversationId,
      anchor: newest,
    }),
  );
  await vi.advanceTimersByTimeAsync(2_000);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("drops elapsed dwell when the document is hidden and ignores send while hidden", async () => {
  const { controller, dispatch, setDocumentVisible } = setup();
  await vi.advanceTimersByTimeAsync(800);
  setDocumentVisible(false);
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(dispatch).not.toHaveBeenCalled();
  setDocumentVisible(true);
  await vi.advanceTimersByTimeAsync(999);
  expect(dispatch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("does not mark a keep-alive view that has become hidden", async () => {
  const { controller, dispatch, input } = setup();
  await vi.advanceTimersByTimeAsync(900);
  controller.update({ ...input, visible: false });
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(dispatch).not.toHaveBeenCalled();
});

it("cancels dwell for manual history, including a jump whose window contains the latest reply", async () => {
  const { controller, dispatch, input, setLatestInViewport } = setup();
  await vi.advanceTimersByTimeAsync(900);
  setLatestInViewport(false);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(dispatch).not.toHaveBeenCalled();
  controller.update({ ...input, isViewingHistory: true });
  setLatestInViewport(true);
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(dispatch).not.toHaveBeenCalled();
});

it("excludes streaming, pending and partial answers even when the user sends", async () => {
  const streaming = timelineItem("streaming", 3, firstBinding, { streaming: true });
  const pending = timelineItem("pending", 3, firstBinding, { status: "pending" });
  const partial = timelineItem("partial", 3);
  expect(timelineReadAnchor(pending)).toBeNull();
  if (partial.item.type !== "assistant_message") throw new Error("Expected assistant fixture");
  expect(
    timelineReadAnchor({ ...partial, item: { ...partial.item, phase: "partial_answer" } }),
  ).toBeNull();
  const { controller, dispatch } = setup({
    latest: timelineReadAnchor(streaming),
    committed: null,
  });
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(dispatch).not.toHaveBeenCalled();
});

it("recognizes finalized user messages and only committed Room sequence anchors", () => {
  const user = timelineItem("sent", 3, firstBinding, { type: "user_message" });
  expect(timelineReadAnchor(user)).toMatchObject({
    kind: "timeline_item",
    turnItemId: user.turnItemId,
  });
  const room = decodeRoomMessage({
    roomId: "room",
    messageId: "message",
    seq: 3,
    author: { kind: "user" },
    sourceId: "source",
    revision: 1,
    publicationStatus: "committed",
    replyToMessageId: null,
    mentions: [],
    bodyText: "hello",
    nativeSource: null,
    createdAt,
    updatedAt: createdAt,
  });
  expect(roomReadAnchor(room)).toEqual({
    kind: "room_seq",
    roomId: "room",
    messageId: "message",
    seq: 3,
  });
  expect(roomReadAnchor({ ...room, publicationStatus: "publishing" })).toBeNull();
  expect(roomReadAnchor({ ...room, publicationStatus: "interrupted" })).toBeNull();
});

it("marks the latest visible message immediately when a user sends", () => {
  const { controller, dispatch } = setup();
  controller.notifyUserSent();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    makeConversationMarkReadEnvelope({
      requestId: "test-request",
      conversationId,
      anchor: newest,
    }),
  );
});

it("dispatches explicit mark-all while browsing earlier history", async () => {
  const { controller, dispatch } = setup({ isViewingHistory: true });
  await expect(controller.markAllRead()).resolves.toBe(true);
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    makeConversationMarkAllReadEnvelope({
      requestId: "test-request",
      conversationId,
    }),
  );
});

it("rejects an equal or unproven newer anchor even on send", async () => {
  const { controller, dispatch, input } = setup({ committed: newest });
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(1_000);
  controller.update({ ...input, committed: older, canAdvanceCommitted: false });
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(dispatch).not.toHaveBeenCalled();
});

it("targets only a projected, committed Room gap and never marks another source or publishing row", () => {
  const roomMessage = (seq: number) =>
    decodeRoomMessage({
      roomId: "room",
      messageId: `reply-${seq}`,
      seq,
      author: { kind: "bot", botId: "bot" },
      sourceId: `source-${seq}`,
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [],
      bodyText: "reply",
      nativeSource: null,
      createdAt,
      updatedAt: createdAt,
    });
  const early = roomMessage(1);
  const late = roomMessage(2);
  const latest = roomReadAnchor(late);
  const gap = roomReadAnchor(early);
  const shared = readState({
    conversationKind: "room",
    cursor: latest,
    unreadCount: 1,
    firstUnreadAnchor: gap,
  });
  expect(roomReadAheadGap([early, late], latest, shared)).toEqual(gap);
  expect(deriveViewportReadTarget([], [early, late], shared, null)).toMatchObject({
    latest: gap,
    gapAnchor: gap,
    committed: latest,
    canAdvanceCommitted: true,
  });
  expect(
    roomReadAheadGap([{ ...early, publicationStatus: "publishing" }, late], latest, shared),
  ).toBeNull();
  expect(roomReadAheadGap([late], latest, shared)).toBeNull();
  expect(
    roomReadAheadGap([{ ...early, messageId: late.messageId }, late], latest, shared),
  ).toBeNull();
  expect(roomReadAheadGap([early, late], latest, { ...shared, unreadCount: 0 })).toBeNull();
  expect(roomReadAheadGap([early, late], newest, shared)).toBeNull();
});

it("derives only a canonical committed anchor with proven ordering from a native window", () => {
  const old = timelineItem("older", 1);
  const latest = timelineItem("latest", 2);
  const draft = timelineItem("draft", 3, undefined, { streaming: true });
  const state = readState({ cursor: older });
  expect(deriveViewportReadTarget([old, latest, draft], [], state, null)).toMatchObject({
    latest: newest,
    committed: older,
    canAdvanceCommitted: true,
  });
  expect(deriveViewportReadTarget([latest], [], state, null).canAdvanceCommitted).toBe(false);
  expect(deriveViewportReadTarget([latest], [], state, old).canAdvanceCommitted).toBe(true);
  expect(deriveViewportReadTarget([], [], null, null).latest).toBeNull();
});

it("deduplicates in-flight and acknowledged anchors while the projection catches up", async () => {
  const { controller, input } = setup({ visible: false });
  const pending = Promise.withResolvers<CommandReceipt>();
  const dispatch = vi.fn((_envelope: CommandEnvelope) => pending.promise);
  controller.update({ ...input, visible: true, dispatch });
  controller.notifyUserSent();
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(dispatch).toHaveBeenCalledTimes(1);
  pending.resolve(receipt(dispatch.mock.calls[0]![0]));
  await pending.promise;
  controller.notifyUserSent();
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("reuses the same request after an ambiguous transport failure", async () => {
  const { controller, input } = setup({ visible: false });
  const requestId = vi.fn(() => "original-id");
  const dispatch = vi
    .fn<(envelope: CommandEnvelope) => Promise<CommandReceipt>>()
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockImplementation(async (envelope) => receipt(envelope));
  controller.update({ ...input, visible: true, dispatch, requestId });
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(dispatch).toHaveBeenCalledTimes(1);
  controller.notifyUserSent();
  await vi.advanceTimersByTimeAsync(0);
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[0]).toEqual(dispatch.mock.calls[1]);
  expect(requestId).toHaveBeenCalledTimes(1);
});

it("does not measure the viewport for an already committed or ineligible read cursor", async () => {
  const geometry = vi.fn(() => true);
  const { controller, input, dispatch } = setup({
    committed: newest,
    isLatestInViewport: geometry,
  });
  controller.refresh();
  expect(geometry).not.toHaveBeenCalled();
  controller.update({ ...input, committed: older, canAdvanceCommitted: false });
  controller.refresh();
  expect(geometry).not.toHaveBeenCalled();
  controller.update({ ...input, committed: older, canAdvanceCommitted: true });
  expect(geometry).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(dispatch).toHaveBeenCalledOnce();
});
