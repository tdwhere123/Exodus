import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  ConversationMarkAllReadCommand,
  ConversationMarkReadCommand,
  ConversationReadAnchor,
  ConversationReadCursorCommand,
  ConversationReadCursorUserCommands,
  ConversationReadState,
} from "@exodus/contracts/conversation";
import {
  CommandEnvelope,
  CommandReceipt,
  commandRequiresHumanPrincipal,
} from "@exodus/contracts/protocol/command";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";

const timestamp = "2026-11-27T10:00:00.000Z";

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

describe("Conversation read cursor contracts", () => {
  it("round-trips timeline and room anchors, read states, and projection envelopes", () => {
    const timelineAnchor = {
      kind: "timeline_item",
      bindingId: "bind-main-1",
      turnItemId: "item-12",
      messageId: "msg-native-12",
    } as const;
    const roomAnchor = {
      kind: "room_seq",
      roomId: "room-1",
      seq: 5,
      messageId: "room-msg-5",
    } as const;

    expectRoundTrip(ConversationReadAnchor, timelineAnchor);
    expectRoundTrip(ConversationReadAnchor, {
      kind: "timeline_item",
      bindingId: "bind-main-1",
      turnItemId: "item-12",
    });
    expectRoundTrip(ConversationReadAnchor, roomAnchor);
    expectRoundTrip(ConversationReadAnchor, {
      kind: "room_seq",
      roomId: "room-1",
      seq: 5,
    });

    const mainReadState = {
      conversationId: "conv-main",
      conversationKind: "main",
      cursor: timelineAnchor,
      unreadCount: 2,
      firstUnreadAnchor: {
        kind: "timeline_item",
        bindingId: "bind-main-2",
        turnItemId: "item-13",
        messageId: null,
      },
      lastDeviceSource: "web:session-1",
      version: 3,
      markedAt: timestamp,
      updatedAt: timestamp,
    } as const;
    const roomReadState = {
      conversationId: "conv-room",
      conversationKind: "room",
      cursor: null,
      unreadCount: 1,
      firstUnreadAnchor: roomAnchor,
      lastDeviceSource: null,
      version: 2,
      markedAt: null,
      updatedAt: timestamp,
    } as const;

    expectRoundTrip(ConversationReadState, mainReadState);
    expectRoundTrip(ConversationReadState, roomReadState);

    const cursor = { streamId: "stream-1", sequence: 10 } as const;
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor,
        bots: [],
        grants: [],
        conversations: [],
        bindings: [],
        currentBindings: [],
        conversationReadStates: [mainReadState, roomReadState],
      },
    });
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "delta",
      delta: {
        cursor,
        event: {
          eventId: "event-read-state-1",
          requestId: "req-mark-read-1",
          occurredAt: timestamp,
          change: {
            kind: "upsert",
            entity: { entity: "conversation_read_state", value: mainReadState },
          },
        },
      },
    });
    expectRoundTrip(DomainProjectionStreamItem, {
      kind: "delta",
      delta: {
        cursor,
        event: {
          eventId: "event-read-state-remove",
          requestId: null,
          occurredAt: timestamp,
          change: {
            kind: "remove",
            key: { entity: "conversation_read_state", conversationId: "conv-main" },
            version: 4,
          },
        },
      },
    });
  });

  it("enforces human-only command policies, strict payloads, and business error receipts", () => {
    expect(ConversationReadCursorUserCommands).toEqual([
      ConversationMarkReadCommand,
      ConversationMarkAllReadCommand,
    ]);
    expect(commandRequiresHumanPrincipal(ConversationMarkReadCommand)).toBe(true);
    expect(commandRequiresHumanPrincipal(ConversationMarkAllReadCommand)).toBe(true);

    const markReadEnvelope = {
      requestId: "req-mark-read",
      command: ConversationMarkReadCommand,
      payload: {
        conversationId: "conv-main",
        anchor: {
          kind: "timeline_item",
          bindingId: "bind-1",
          turnItemId: "item-1",
          messageId: null,
        },
        deviceSource: "desktop",
      },
    } as const;
    const markAllEnvelope = {
      requestId: "req-mark-all",
      command: ConversationMarkAllReadCommand,
      payload: {
        conversationId: null,
        deviceSource: "web",
      },
    } as const;

    expectRoundTrip(ConversationReadCursorCommand, markReadEnvelope);
    expectRoundTrip(CommandEnvelope, markReadEnvelope);
    expectRoundTrip(ConversationReadCursorCommand, markAllEnvelope);
    expectRoundTrip(CommandEnvelope, markAllEnvelope);
    expectRoundTrip(CommandEnvelope, {
      requestId: "req-mark-all-empty",
      command: ConversationMarkAllReadCommand,
      payload: {},
    });

    const readState = {
      conversationId: "conv-main",
      conversationKind: "main",
      cursor: markReadEnvelope.payload.anchor,
      unreadCount: 0,
      firstUnreadAnchor: null,
      lastDeviceSource: "desktop",
      version: 2,
      markedAt: timestamp,
      updatedAt: timestamp,
    } as const;

    expectRoundTrip(CommandReceipt, {
      requestId: markReadEnvelope.requestId,
      receiptId: "receipt-mark-read",
      command: ConversationMarkReadCommand,
      createdAt: timestamp,
      outcome: {
        kind: "success",
        value: { readState, advanced: true },
      },
    });

    for (const reason of [
      "conversation_not_found",
      "invalid_anchor",
      "anchor_not_finalized",
      "anchor_kind_mismatch",
    ] as const) {
      expectRoundTrip(CommandReceipt, {
        requestId: markReadEnvelope.requestId,
        receiptId: `receipt-err-${reason}`,
        command: ConversationMarkReadCommand,
        createdAt: timestamp,
        outcome: {
          kind: "error",
          error: {
            _tag: "target_invalidated",
            detail: {
              _tag: "conversation_read_cursor_invalid",
              conversationId: "conv-main",
              reason,
            },
          },
        },
      });
    }

    expectRoundTrip(CommandReceipt, {
      requestId: markAllEnvelope.requestId,
      receiptId: "receipt-mark-all",
      command: ConversationMarkAllReadCommand,
      createdAt: timestamp,
      outcome: {
        kind: "success",
        value: { updatedStates: [readState], advancedCount: 1 },
      },
    });

    const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
    const decodeAnchor = Schema.decodeUnknownSync(ConversationReadAnchor);
    expect(() => decodeAnchor({ kind: "room_seq", roomId: "room-1", seq: 0 })).toThrow();
    expect(() =>
      decodeEnvelope({
        ...markReadEnvelope,
        payload: { ...markReadEnvelope.payload, deviceSource: "   " },
      }),
    ).toThrow();
    expect(() =>
      decodeEnvelope({
        ...markReadEnvelope,
        payload: { ...markReadEnvelope.payload, extra: true },
      }),
    ).toThrow();
    expect(() =>
      decodeEnvelope({
        ...markAllEnvelope,
        expectedVersion: 1,
      }),
    ).toThrow();
  });
});
