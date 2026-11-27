import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  ConversationId,
  DeliveryId,
  MessageId as NativeMessageId,
  PositiveInt,
  RoomId,
  TurnItemId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import {
  ConversationMarkAllReadCommand,
  ConversationMarkReadCommand,
  ConversationReadCursorCommand,
  ConversationReadState,
  MessageId as RoomMessageId,
  type ConversationReadAnchor,
} from "@exodus/contracts/conversation";
import { WorkDeliveryProjection } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
  foldDomainProjectionStream,
} from "../../../src/protocol/projection/projectionReducer.ts";
import {
  makeConversationMarkAllReadEnvelope,
  makeConversationMarkReadEnvelope,
} from "../../../src/conversation/read-cursor/envelopes.ts";
import {
  selectConversationFirstUnreadAnchor,
  selectConversationReadCursor,
  selectConversationReadState,
  selectConversationUnreadCount,
  selectTotalUnreadCount,
  selectUnreadConversationStates,
} from "../../../src/conversation/read-cursor/selectors.ts";

const T1 = "2026-11-28T00:01:00.000Z";
const T2 = "2026-11-28T00:02:00.000Z";
const T3 = "2026-11-28T00:03:00.000Z";
const T4 = "2026-11-28T00:04:00.000Z";
const T5 = "2026-11-28T00:05:00.000Z";

const decodeCommandEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeReadCursorCommand = Schema.decodeUnknownSync(ConversationReadCursorCommand);
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeReadState = Schema.decodeUnknownSync(ConversationReadState);
const decodeWorkDelivery = Schema.decodeUnknownSync(WorkDeliveryProjection);

const CONV_MAIN = ConversationId.make("conv-main-1");
const CONV_ROOM = ConversationId.make("conv-room-1");
const CONV_FORK = ConversationId.make("conv-fork-1");
const CONV_MISSING = ConversationId.make("conv-missing");
const BIND_MAIN = BindingId.make("bind-main-1");
const BIND_FORK = BindingId.make("bind-fork-1");
const ROOM_1 = RoomId.make("room-1");
const ITEM_1 = TurnItemId.make("item-1");
const ITEM_2 = TurnItemId.make("item-2");
const ITEM_3 = TurnItemId.make("item-3");
const MSG_1 = NativeMessageId.make("msg-1");
const MSG_2 = NativeMessageId.make("msg-2");
const MSG_3 = NativeMessageId.make("msg-3");
const RMSG_1 = RoomMessageId.make("rmsg-1");
const RMSG_2 = RoomMessageId.make("rmsg-2");
const RMSG_3 = RoomMessageId.make("rmsg-3");
const WORK_1 = WorkItemId.make("work-1");
const ATT_1 = WorkAttemptId.make("att-1");
const DEL_1 = DeliveryId.make("del-1");

const deltaReadState = (sequence: number, eventId: string, state: ConversationReadState) =>
  decodeStreamItem({
    kind: "delta",
    delta: {
      cursor: decodeCursor({ streamId: "stream-1", sequence }),
      event: {
        eventId,
        requestId: null,
        occurredAt: state.updatedAt,
        change: {
          kind: "upsert",
          entity: {
            entity: "conversation_read_state",
            value: state,
          },
        },
      },
    },
  });

describe("Exodus conversation read-cursor client-runtime", () => {
  it("builds valid markRead and markAllRead command envelopes and binds operate scope", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates read-cursor dispatch metadata"),
        ),
      ),
    );

    const timelineAnchor: ConversationReadAnchor = {
      kind: "timeline_item",
      bindingId: BIND_MAIN,
      turnItemId: ITEM_1,
      messageId: MSG_1,
    };
    const forkAnchor: ConversationReadAnchor = {
      kind: "timeline_item",
      bindingId: BIND_FORK,
      turnItemId: ITEM_2,
    };
    const roomAnchor: ConversationReadAnchor = {
      kind: "room_seq",
      roomId: ROOM_1,
      seq: PositiveInt.make(3),
      messageId: RMSG_3,
    };

    const markMain = makeConversationMarkReadEnvelope({
      requestId: "req-mark-main",
      conversationId: CONV_MAIN,
      anchor: timelineAnchor,
      deviceSource: "  web-client  ",
    });
    const markForkWithoutSource = makeConversationMarkReadEnvelope({
      requestId: "req-mark-fork",
      conversationId: CONV_FORK,
      anchor: forkAnchor,
    });
    const markRoomNullSource = makeConversationMarkReadEnvelope({
      requestId: "req-mark-room",
      conversationId: CONV_ROOM,
      anchor: roomAnchor,
      deviceSource: null,
    });
    const markAllGlobal = makeConversationMarkAllReadEnvelope({
      requestId: "req-mark-all-global",
    });
    const markAllGlobalNullScope = makeConversationMarkAllReadEnvelope({
      requestId: "req-mark-all-null",
      conversationId: null,
      deviceSource: "desktop-app",
    });
    const markAllSingle = makeConversationMarkAllReadEnvelope({
      requestId: "req-mark-all-single",
      conversationId: CONV_ROOM,
      deviceSource: null,
    });

    expect(markMain.command).toBe(ConversationMarkReadCommand);
    expect(markMain.payload).toEqual({
      conversationId: CONV_MAIN,
      anchor: timelineAnchor,
      deviceSource: "web-client",
    });

    expect(markForkWithoutSource.command).toBe(ConversationMarkReadCommand);
    expect("deviceSource" in markForkWithoutSource.payload).toBe(false);

    expect(markRoomNullSource.payload.deviceSource).toBeNull();

    expect(markAllGlobal.command).toBe(ConversationMarkAllReadCommand);
    expect("conversationId" in markAllGlobal.payload).toBe(false);
    expect("deviceSource" in markAllGlobal.payload).toBe(false);

    expect(markAllGlobalNullScope.payload).toEqual({
      conversationId: null,
      deviceSource: "desktop-app",
    });
    expect(markAllSingle.payload).toEqual({
      conversationId: CONV_ROOM,
      deviceSource: null,
    });

    for (const envelope of [
      markMain,
      markForkWithoutSource,
      markRoomNullSource,
      markAllGlobal,
      markAllGlobalNullScope,
      markAllSingle,
    ]) {
      expect("expectedVersion" in envelope).toBe(false);
      expect(decodeCommandEnvelope(envelope)).toEqual(envelope);
      expect(decodeReadCursorCommand(envelope)).toEqual(envelope);
      expect(dispatch.requiredScopes(envelope)).toEqual([AuthOrchestrationOperateScope]);
    }

    expect(() =>
      makeConversationMarkReadEnvelope({
        requestId: "req-blank-source",
        conversationId: CONV_MAIN,
        anchor: timelineAnchor,
        deviceSource: "   ",
      }),
    ).toThrow();
    expect(() =>
      makeConversationMarkReadEnvelope({
        requestId: "req-bad-seq",
        conversationId: CONV_ROOM,
        anchor: { kind: "room_seq", roomId: ROOM_1, seq: 0 as never },
      }),
    ).toThrow();
    expect(() =>
      makeConversationMarkAllReadEnvelope({
        requestId: "   ",
      }),
    ).toThrow();
  });

  it("hydrates snapshots, folds deltas, and drives selectors across Main, Room, and Fork", () => {
    const mainUnread = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: null,
      unreadCount: 2,
      firstUnreadAnchor: {
        kind: "timeline_item",
        bindingId: BIND_MAIN,
        turnItemId: ITEM_1,
        messageId: MSG_1,
      },
      lastDeviceSource: null,
      version: 1,
      markedAt: null,
      updatedAt: T1,
    });
    const roomUnread = decodeReadState({
      conversationId: CONV_ROOM,
      conversationKind: "room",
      cursor: { kind: "room_seq", roomId: ROOM_1, seq: 1, messageId: RMSG_1 },
      unreadCount: 1,
      firstUnreadAnchor: { kind: "room_seq", roomId: ROOM_1, seq: 2, messageId: RMSG_2 },
      lastDeviceSource: "desktop",
      version: 2,
      markedAt: T1,
      updatedAt: T2,
    });
    const forkCaughtUp = decodeReadState({
      conversationId: CONV_FORK,
      conversationKind: "fork",
      cursor: { kind: "timeline_item", bindingId: BIND_FORK, turnItemId: ITEM_1, messageId: MSG_1 },
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "web",
      version: 2,
      markedAt: T1,
      updatedAt: T1,
    });

    const hydrated = foldDomainProjectionStream([
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 10 }),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          conversationReadStates: [mainUnread, roomUnread, forkCaughtUp],
        },
      }),
    ]);

    expect(selectConversationReadState(hydrated, CONV_MAIN)).toEqual(mainUnread);
    expect(selectConversationReadState(hydrated, CONV_MISSING)).toBeNull();
    expect(selectConversationReadCursor(hydrated, CONV_MAIN)).toBeNull();
    expect(selectConversationReadCursor(hydrated, CONV_ROOM)).toEqual(roomUnread.cursor);
    expect(selectConversationReadCursor(hydrated, CONV_MISSING)).toBeNull();
    expect(selectConversationUnreadCount(hydrated, CONV_MAIN)).toBe(2);
    expect(selectConversationUnreadCount(hydrated, CONV_FORK)).toBe(0);
    expect(selectConversationUnreadCount(hydrated, CONV_MISSING)).toBe(0);
    expect(selectConversationFirstUnreadAnchor(hydrated, CONV_MAIN)).toEqual(
      mainUnread.firstUnreadAnchor,
    );
    expect(selectConversationFirstUnreadAnchor(hydrated, CONV_FORK)).toBeNull();
    expect(selectConversationFirstUnreadAnchor(hydrated, CONV_MISSING)).toBeNull();
    expect(selectUnreadConversationStates(hydrated).map((item) => item.conversationId)).toEqual([
      CONV_ROOM,
      CONV_MAIN,
    ]);
    expect(selectTotalUnreadCount(hydrated)).toBe(3);
    expect(selectTotalUnreadCount(hydrated, "main")).toBe(2);
    expect(selectTotalUnreadCount(hydrated, "room")).toBe(1);
    expect(selectTotalUnreadCount(hydrated, "fork")).toBe(0);

    // Fork receives new unread replies at T2 (tie on updatedAt with CONV_ROOM, ordered by conversationId),
    // while Room is marked read.
    const forkUpdated = decodeReadState({
      conversationId: CONV_FORK,
      conversationKind: "fork",
      cursor: forkCaughtUp.cursor,
      unreadCount: 3,
      firstUnreadAnchor: {
        kind: "timeline_item",
        bindingId: BIND_FORK,
        turnItemId: ITEM_2,
        messageId: MSG_2,
      },
      lastDeviceSource: "web",
      version: 3,
      markedAt: T1,
      updatedAt: T2,
    });
    const roomCaughtUp = decodeReadState({
      conversationId: CONV_ROOM,
      conversationKind: "room",
      cursor: { kind: "room_seq", roomId: ROOM_1, seq: 2, messageId: RMSG_2 },
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "mobile-ios",
      version: 3,
      markedAt: T3,
      updatedAt: T3,
    });

    const updated = foldDomainProjectionStream(
      [deltaReadState(11, "evt-fork-unread", forkUpdated), deltaReadState(12, "evt-room-read", roomCaughtUp)],
      hydrated,
    );

    expect(selectUnreadConversationStates(updated).map((item) => item.conversationId)).toEqual([
      CONV_FORK,
      CONV_MAIN,
    ]);
    expect(selectTotalUnreadCount(updated)).toBe(5);
    expect(selectTotalUnreadCount(updated, "room")).toBe(0);
    expect(selectTotalUnreadCount(updated, "fork")).toBe(3);
    expect(selectConversationUnreadCount(updated, CONV_ROOM)).toBe(0);
    expect(selectConversationFirstUnreadAnchor(updated, CONV_ROOM)).toBeNull();
    expect(selectConversationReadState(updated, CONV_ROOM)?.lastDeviceSource).toBe("mobile-ios");
  });

  it("converges two clients folding the same snapshot and delta stream", () => {
    const initialRoom = decodeReadState({
      conversationId: CONV_ROOM,
      conversationKind: "room",
      cursor: { kind: "room_seq", roomId: ROOM_1, seq: 1, messageId: RMSG_1 },
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "desktop",
      version: 2,
      markedAt: T1,
      updatedAt: T1,
    });
    const snapshot = decodeStreamItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
        bots: [],
        grants: [],
        conversations: [],
        bindings: [],
        currentBindings: [],
        conversationReadStates: [initialRoom],
      },
    });
    const syncItem = decodeStreamItem({
      kind: "synchronized",
      cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
    });
    const unreadDelta = deltaReadState(
      2,
      "evt-room-msg-2",
      decodeReadState({
        conversationId: CONV_ROOM,
        conversationKind: "room",
        cursor: { kind: "room_seq", roomId: ROOM_1, seq: 1, messageId: RMSG_1 },
        unreadCount: 1,
        firstUnreadAnchor: { kind: "room_seq", roomId: ROOM_1, seq: 2, messageId: RMSG_2 },
        lastDeviceSource: "desktop",
        version: 3,
        markedAt: T1,
        updatedAt: T2,
      }),
    );
    const markedOnClientADelta = deltaReadState(
      3,
      "evt-room-mark-web",
      decodeReadState({
        conversationId: CONV_ROOM,
        conversationKind: "room",
        cursor: { kind: "room_seq", roomId: ROOM_1, seq: 2, messageId: RMSG_2 },
        unreadCount: 0,
        firstUnreadAnchor: null,
        lastDeviceSource: "web",
        version: 4,
        markedAt: T3,
        updatedAt: T3,
      }),
    );

    const clientA = foldDomainProjectionStream([snapshot, syncItem, unreadDelta, markedOnClientADelta]);
    const clientB = foldDomainProjectionStream([
      snapshot,
      syncItem,
      unreadDelta,
      markedOnClientADelta,
    ]);

    expect(clientA).toEqual(clientB);
    expect(selectConversationReadState(clientB, CONV_ROOM)).toEqual(
      selectConversationReadState(clientA, CONV_ROOM),
    );
    expect(selectConversationReadCursor(clientB, CONV_ROOM)).toEqual({
      kind: "room_seq",
      roomId: ROOM_1,
      seq: PositiveInt.make(2),
      messageId: RMSG_2,
    });
    expect(selectConversationUnreadCount(clientB, CONV_ROOM)).toBe(0);
    expect(selectConversationReadState(clientB, CONV_ROOM)?.lastDeviceSource).toBe("web");
  });

  it("enforces entity version watermark monotonicity against stale read-state deltas", () => {
    const current = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: { kind: "timeline_item", bindingId: BIND_MAIN, turnItemId: ITEM_3, messageId: MSG_3 },
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "web-primary",
      version: 5,
      markedAt: T3,
      updatedAt: T3,
    });
    const staleLowerVersion = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: { kind: "timeline_item", bindingId: BIND_MAIN, turnItemId: ITEM_1, messageId: MSG_1 },
      unreadCount: 2,
      firstUnreadAnchor: {
        kind: "timeline_item",
        bindingId: BIND_MAIN,
        turnItemId: ITEM_2,
        messageId: MSG_2,
      },
      lastDeviceSource: "stale-client",
      version: 4,
      markedAt: T1,
      updatedAt: T2,
    });
    const staleEqualVersion = decodeReadState({
      ...staleLowerVersion,
      version: 5,
    });
    const newerVersion = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: current.cursor,
      unreadCount: 1,
      firstUnreadAnchor: {
        kind: "timeline_item",
        bindingId: BIND_MAIN,
        turnItemId: TurnItemId.make("item-4"),
        messageId: NativeMessageId.make("msg-4"),
      },
      lastDeviceSource: "web-primary",
      version: 6,
      markedAt: T3,
      updatedAt: T4,
    });

    let state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 20 }),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          conversationReadStates: [current],
        },
      }),
    );
    state = applyDomainProjectionStreamItem(state, deltaReadState(21, "evt-stale-lt", staleLowerVersion));
    state = applyDomainProjectionStreamItem(state, deltaReadState(22, "evt-stale-eq", staleEqualVersion));

    expect(selectConversationReadState(state, CONV_MAIN)).toEqual(current);
    expect(selectConversationUnreadCount(state, CONV_MAIN)).toBe(0);
    expect(selectConversationReadCursor(state, CONV_MAIN)).toEqual(current.cursor);

    state = applyDomainProjectionStreamItem(state, deltaReadState(23, "evt-newer", newerVersion));
    expect(selectConversationReadState(state, CONV_MAIN)).toEqual(newerVersion);
    expect(selectConversationUnreadCount(state, CONV_MAIN)).toBe(1);
  });

  it("grows unread counts as finalized replies arrive and clears them on mark-read", () => {
    const baseline = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: { kind: "timeline_item", bindingId: BIND_MAIN, turnItemId: ITEM_1, messageId: MSG_1 },
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "desktop",
      version: 2,
      markedAt: T1,
      updatedAt: T1,
    });
    const firstReply = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: baseline.cursor,
      unreadCount: 1,
      firstUnreadAnchor: {
        kind: "timeline_item",
        bindingId: BIND_MAIN,
        turnItemId: ITEM_2,
        messageId: MSG_2,
      },
      lastDeviceSource: "desktop",
      version: 3,
      markedAt: T1,
      updatedAt: T2,
    });
    const secondReply = decodeReadState({
      ...firstReply,
      unreadCount: 2,
      version: 4,
      updatedAt: T3,
    });
    const markedRead = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: { kind: "timeline_item", bindingId: BIND_MAIN, turnItemId: ITEM_3, messageId: MSG_3 },
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "web",
      version: 5,
      markedAt: T4,
      updatedAt: T4,
    });

    const snapshot = decodeStreamItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
        bots: [],
        grants: [],
        conversations: [],
        bindings: [],
        currentBindings: [],
        conversationReadStates: [baseline],
      },
    });

    const afterReplies = foldDomainProjectionStream([
      snapshot,
      deltaReadState(2, "evt-r1", firstReply),
      deltaReadState(3, "evt-r2", secondReply),
    ]);
    expect(selectConversationReadCursor(afterReplies, CONV_MAIN)).toEqual(baseline.cursor);
    expect(selectConversationUnreadCount(afterReplies, CONV_MAIN)).toBe(2);
    expect(selectConversationFirstUnreadAnchor(afterReplies, CONV_MAIN)).toEqual(
      firstReply.firstUnreadAnchor,
    );
    expect(selectTotalUnreadCount(afterReplies)).toBe(2);

    const afterMarkRead = applyDomainProjectionStreamItem(
      afterReplies,
      deltaReadState(4, "evt-mark", markedRead),
    );
    expect(selectConversationReadCursor(afterMarkRead, CONV_MAIN)).toEqual(markedRead.cursor);
    expect(selectConversationUnreadCount(afterMarkRead, CONV_MAIN)).toBe(0);
    expect(selectConversationFirstUnreadAnchor(afterMarkRead, CONV_MAIN)).toBeNull();
    expect(selectUnreadConversationStates(afterMarkRead)).toEqual([]);
    expect(selectTotalUnreadCount(afterMarkRead)).toBe(0);
  });

  it("keeps conversation read states strictly orthogonal from work delivery receipts", () => {
    const initialReadState = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: { kind: "timeline_item", bindingId: BIND_MAIN, turnItemId: ITEM_1, messageId: MSG_1 },
      unreadCount: 1,
      firstUnreadAnchor: {
        kind: "timeline_item",
        bindingId: BIND_MAIN,
        turnItemId: ITEM_2,
        messageId: MSG_2,
      },
      lastDeviceSource: "desktop",
      version: 2,
      markedAt: T1,
      updatedAt: T2,
    });
    const initialDelivery = decodeWorkDelivery({
      deliveryId: DEL_1,
      workItemId: WORK_1,
      attemptId: ATT_1,
      targetConversationId: CONV_MAIN,
      targetBindingId: BIND_MAIN,
      kind: "result_published",
      result: null,
      publishedAt: T1,
      uiDeliveredAt: null,
      userViewedAt: null,
      observedByRunId: null,
      observedAt: null,
      version: 1,
    });

    const baseState = foldDomainProjectionStream([
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          conversationReadStates: [initialReadState],
          workDeliveries: [initialDelivery],
        },
      }),
    ]);

    const viewedDelivery = decodeWorkDelivery({
      ...initialDelivery,
      uiDeliveredAt: T3,
      userViewedAt: T4,
      version: 2,
    });
    const afterWorkReceipts = applyDomainProjectionStreamItem(
      baseState,
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 2 }),
          event: {
            eventId: "evt-work-viewed",
            requestId: null,
            occurredAt: T4,
            change: {
              kind: "upsert",
              entity: {
                entity: "work_delivery",
                value: viewedDelivery,
              },
            },
          },
        },
      }),
    );

    expect(afterWorkReceipts.workDeliveries[DEL_1]).toEqual(viewedDelivery);
    expect(afterWorkReceipts.conversationReadStates).toEqual(baseState.conversationReadStates);
    expect(selectConversationUnreadCount(afterWorkReceipts, CONV_MAIN)).toBe(1);
    expect(selectConversationFirstUnreadAnchor(afterWorkReceipts, CONV_MAIN)).toEqual(
      initialReadState.firstUnreadAnchor,
    );

    const markedReadState = decodeReadState({
      conversationId: CONV_MAIN,
      conversationKind: "main",
      cursor: { kind: "timeline_item", bindingId: BIND_MAIN, turnItemId: ITEM_2, messageId: MSG_2 },
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "web",
      version: 3,
      markedAt: T5,
      updatedAt: T5,
    });
    const afterMarkRead = applyDomainProjectionStreamItem(
      afterWorkReceipts,
      deltaReadState(3, "evt-conv-read", markedReadState),
    );

    expect(selectConversationUnreadCount(afterMarkRead, CONV_MAIN)).toBe(0);
    expect(afterMarkRead.workDeliveries).toEqual(afterWorkReceipts.workDeliveries);
    expect(afterMarkRead.workDeliveries[DEL_1]?.userViewedAt).toBe(T4);
    expect(afterMarkRead.workDeliveries[DEL_1]?.uiDeliveredAt).toBe(T3);
  });
});
