import {
  timestamp,
  cursor,
  bot,
  grant,
  binding,
  currentBinding,
  decodeBinding,
  decodeBot,
  decodeCurrent,
  decodeGrant,
  snapshot,
  delta,
} from "./projectionStream.testkit.ts";
import {
  selectThreadQueueBinding,
  selectThreadQueueRuns,
} from "../../../src/protocol/projection/projection.ts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { RecipientDelivery, Room, RoomMember, RoomMessage } from "@exodus/contracts/conversation";
import {
  applyDomainProjectionStreamItem,
  currentBindingKey,
  domainProjectionSubscribeRequest,
  foldDomainProjectionStream,
  grantKey,
  roomMemberKey,
} from "../../../src/protocol/projection/projectionReducer.ts";

const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeRoomMember = Schema.decodeUnknownSync(RoomMember);
const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);
const decodeRecipientDelivery = Schema.decodeUnknownSync(RecipientDelivery);

describe("thread queue binding authority", () => {
  it("rejects a conversation pointer whose binding belongs to a different conversation", () => {
    const target = binding(1);
    const state = foldDomainProjectionStream([
      snapshot(1, {
        bindings: [target],
        currentBindings: [
          decodeCurrent({
            ...currentBinding(1),
            scope: { kind: "conversation", conversationId: "another-conversation" },
          }),
        ],
      }),
    ]);
    expect(selectThreadQueueBinding(state, target.threadId)).toBeNull();
    expect(selectThreadQueueRuns(state, target.threadId)).toBeNull();
  });

  it("keeps a Worker's private queue separate from shared runs and withholds it during replay", () => {
    const target = decodeBinding({ ...binding(1), kind: "ephemeral_worker" });
    const state = foldDomainProjectionStream([snapshot(1, { bindings: [target] })]);
    expect(selectThreadQueueBinding(state, target.threadId)).toEqual(target);
    expect(selectThreadQueueRuns(state, target.threadId)).toBeNull();
    for (const paused of [
      { ...state, replaying: true },
      { ...state, cursor: null },
      { ...state, resync: { reason: "gap" as const } },
      { ...state, bindings: {} },
      {
        ...state,
        bindings: {
          [target.bindingId]: { ...target, status: "invalidated" as const },
        },
      },
    ]) {
      expect(selectThreadQueueBinding(paused, target.threadId)).toBeNull();
    }
  });

  it("uses only a current Main binding and preserves a synchronized empty queue", () => {
    const target = binding(1);
    const state = foldDomainProjectionStream([
      snapshot(1, { bindings: [target], currentBindings: [currentBinding(1)] }),
    ]);
    expect(selectThreadQueueBinding(state, target.threadId)).toEqual(target);
    expect(selectThreadQueueRuns(state, target.threadId)).toEqual([]);
    expect(selectThreadQueueBinding({ ...state, currentBindings: {} }, target.threadId)).toBeNull();
  });
});

it("keeps grant and Room member keys separate when IDs contain colons", () => {
  const grants = [
    decodeGrant({ ...grant(1), botId: "a:b", projectId: "c" }),
    decodeGrant({ ...grant(1), botId: "a", projectId: "b:c" }),
  ];
  const bindings = [
    decodeCurrent({
      ...currentBinding(1),
      scope: {
        kind: "room_member",
        roomId: "a:b",
        botId: "c",
        scopeProjectId: null,
      },
    }),
    decodeCurrent({
      ...currentBinding(1, "binding-2"),
      scope: {
        kind: "room_member",
        roomId: "a",
        botId: "b:c",
        scopeProjectId: null,
      },
    }),
  ];
  const [firstGrant, secondGrant] = [grants[0]!, grants[1]!];
  const [firstBinding, secondBinding] = [bindings[0]!, bindings[1]!];
  const state = foldDomainProjectionStream([
    snapshot(1, { grants, currentBindings: bindings }),
    delta(2, {
      kind: "remove",
      key: {
        entity: "grant",
        botId: firstGrant.botId,
        projectId: firstGrant.projectId,
      },
      version: 3,
    }),
    delta(3, {
      kind: "remove",
      key: {
        entity: "current_binding",
        scope: firstBinding.scope,
      },
      version: 3,
    }),
    delta(4, {
      kind: "upsert",
      entity: {
        entity: "grant",
        value: { ...secondGrant, revision: 2 },
      },
    }),
    delta(5, {
      kind: "upsert",
      entity: {
        entity: "current_binding",
        value: { ...secondBinding, version: 2 },
      },
    }),
  ]);
  expect(state.grants[grantKey(firstGrant.botId, firstGrant.projectId)]).toBeUndefined();
  expect(state.grants[grantKey(secondGrant.botId, secondGrant.projectId)]?.revision).toBe(2);
  expect(state.currentBindings[currentBindingKey(firstBinding.scope)]).toBeUndefined();
  expect(state.currentBindings[currentBindingKey(secondBinding.scope)]?.version).toBe(2);
});

it("folds duplicate Room messages in page order and preserves tombstones after reconnect", () => {
  const message = decodeRoomMessage({
    messageId: "msg-1",
    roomId: "room-1",
    seq: 1,
    author: { kind: "user" },
    sourceId: "src-1",
    revision: 1,
    publicationStatus: "publishing",
    replyToMessageId: null,
    mentions: [],
    bodyText: "partial",
    nativeSource: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const committed = decodeRoomMessage({
    ...message,
    revision: 2,
    publicationStatus: "committed",
    bodyText: "complete",
  });
  const first = snapshot(9, { roomMessages: [message], bots: [bot(1), bot(2, "tie")] });
  const second = snapshot(9, { roomMessages: [committed], bots: [bot(3)] });
  const winner = decodeBot({ ...bot(2, "tie"), name: "last entry wins" });
  const last = snapshot(9, { roomMessages: [message], bots: [bot(2), winner] });
  if (first.kind !== "snapshot" || second.kind !== "snapshot" || last.kind !== "snapshot") {
    throw new Error("Expected snapshot");
  }
  const initial = foldDomainProjectionStream([snapshot(5, { bots: [bot(1, "old")] })]);
  const pending = foldDomainProjectionStream(
    [
      { ...first, last: false },
      { ...second, page: 1, last: false },
    ],
    initial,
  );
  expect(pending.cursor).toBe(initial.cursor);
  expect(pending.bots).toBe(initial.bots);
  expect(pending.roomMessages).toBe(initial.roomMessages);
  expect(domainProjectionSubscribeRequest(pending)).toEqual({ after: null });

  const complete = applyDomainProjectionStreamItem(pending, { ...last, page: 2 });
  expect(complete).toEqual(
    foldDomainProjectionStream([
      snapshot(9, { roomMessages: [committed], bots: [bot(3), winner] }),
    ]),
  );
  expect(domainProjectionSubscribeRequest(complete)).toEqual({ after: cursor(9) });
  const removed = foldDomainProjectionStream(
    [
      delta(10, {
        kind: "remove",
        key: { entity: "room_message", messageId: "msg-1" },
        version: 3,
      }),
      delta(12, { kind: "upsert", entity: { entity: "room_message", value: committed } }),
    ],
    complete,
  );
  expect(removed.roomMessages).toEqual({});
  expect(removed.watermarks["room_message:msg-1"]).toBe(3);
  expect(domainProjectionSubscribeRequest(removed)).toEqual({ after: cursor(12) });
});

it("hydrates Room entities, deduplicates reconnect replays, and protects message and delivery monotonicity", () => {
  const room = (revision: number, name = `Room ${revision}`) =>
    decodeRoom({
      roomId: "room-1",
      conversationId: "conv-room-1",
      name,
      coordinatorBotId: "bot-1",
      projectId: null,
      nextSeq: 3,
      revision,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const member = (
    roomId: string,
    botId: string,
    revision: number,
    status: "active" | "removed" = "active",
  ) =>
    decodeRoomMember({
      roomId,
      botId,
      status,
      revision,
      joinedAt: timestamp,
      removedAt: status === "removed" ? timestamp : null,
      updatedAt: timestamp,
    });

  const roomMessage = (input: {
    readonly messageId: string;
    readonly seq: number;
    readonly revision: number;
    readonly publicationStatus: "publishing" | "committed" | "interrupted" | "deleted";
    readonly bodyText: string;
  }) =>
    decodeRoomMessage({
      messageId: input.messageId,
      roomId: "room-1",
      seq: input.seq,
      author: { kind: "bot", botId: "bot-1" },
      sourceId: `src-${input.messageId}`,
      revision: input.revision,
      publicationStatus: input.publicationStatus,
      replyToMessageId: null,
      mentions: [],
      bodyText: input.bodyText,
      nativeSource: { threadId: "thread-room-1", runId: "run-1", messageId: null },
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const delivery = (input: {
    readonly deliveryId: string;
    readonly status:
      | "accepted"
      | "dispatching"
      | "native_accepted"
      | "rejected"
      | "unknown"
      | "cancelled";
    readonly version: number;
    readonly retryCount?: number;
  }) =>
    decodeRecipientDelivery({
      deliveryId: input.deliveryId,
      roomId: "room-1",
      messageId: "msg-1",
      messageRevision: 1,
      recipientBotId: "bot-1",
      bindingId: "bind-room-1",
      frozenInput: {
        bindingGeneration: 1,
        modelSelection: { instanceId: "pi", model: "local/model", effort: null },
        sources: [{ sourceId: "src-msg-1", revision: 1 }],
      },
      commandId: `cmd-${input.deliveryId}`,
      status: input.status,
      nativeAcceptance:
        input.status === "native_accepted" || input.status === "cancelled"
          ? { threadId: "thread-room-1", runId: "run-1" }
          : null,
      retryCount: input.retryCount ?? 0,
      version: input.version,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const colonMemberA = member("a:b", "c", 1);
  const colonMemberB = member("a", "b:c", 1);
  const page0 = snapshot(4, {
    rooms: [room(1, "Old name"), room(2, "Current name")],
    recipientDeliveries: [
      delivery({ deliveryId: "del-versioned", status: "accepted", version: 1 }),
    ],
    roomMembers: [colonMemberA, colonMemberB, member("room-1", "bot-1", 1)],
  });
  const page1 = snapshot(4, {
    roomMessages: [
      roomMessage({
        messageId: "msg-2",
        seq: 2,
        revision: 2,
        publicationStatus: "publishing",
        bodyText: "Partial",
      }),
    ],
    recipientDeliveries: [
      delivery({ deliveryId: "del-versioned", status: "dispatching", version: 2 }),
    ],
  });
  if (page0.kind !== "snapshot" || page1.kind !== "snapshot") throw new Error("Expected snapshot");

  const state = foldDomainProjectionStream([
    { ...page0, last: false },
    { ...page1, page: 1, last: true },
    // Older snapshot replay on the same stream must be ignored.
    snapshot(2, { rooms: [room(1, "Stale snapshot")] }),
    // Replayed delta cursor must be ignored.
    delta(4, { kind: "upsert", entity: { entity: "room", value: room(99, "Should not apply") } }),
    // Stale room revision is ignored while newer revision applies.
    delta(5, { kind: "upsert", entity: { entity: "room", value: room(1, "Stale delta") } }),
    delta(6, { kind: "upsert", entity: { entity: "room", value: room(3, "Renamed room") } }),
    // Streaming update preserves immutable seq = 2 and interrupted publication finality.
    delta(7, {
      kind: "upsert",
      entity: {
        entity: "room_message",
        value: roomMessage({
          messageId: "msg-2",
          seq: 2,
          revision: 3,
          publicationStatus: "interrupted",
          bodyText: "Partial stopped",
        }),
      },
    }),
    // True stale older revision never regresses interrupted publication finality.
    delta(8, {
      kind: "upsert",
      entity: {
        entity: "room_message",
        value: roomMessage({
          messageId: "msg-2",
          seq: 2,
          revision: 2,
          publicationStatus: "publishing",
          bodyText: "Stale replay overwrite",
        }),
      },
    }),
    // Versioned delivery ignores stale version and accepts server-authoritative retry/failure transitions.
    delta(9, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ deliveryId: "del-versioned", status: "accepted", version: 1 }),
      },
    }),
    delta(10, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ deliveryId: "del-versioned", status: "rejected", version: 3 }),
      },
    }),
    delta(11, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({
          deliveryId: "del-versioned",
          status: "accepted",
          version: 4,
          retryCount: 1,
        }),
      },
    }),
    // A higher retry count cannot supersede a tombstone at the same version.
    delta(12, {
      kind: "remove",
      key: { entity: "recipient_delivery", deliveryId: "del-versioned" },
      version: 5,
    }),
    delta(13, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({
          deliveryId: "del-versioned",
          status: "accepted",
          version: 5,
          retryCount: 2,
        }),
      },
    }),
    // Removal tombstone blocks resurrection of colon member A without affecting colon member B.
    delta(14, {
      kind: "remove",
      key: { entity: "room_member", roomId: "a:b", botId: "c" },
      version: 2,
    }),
    delta(15, {
      kind: "upsert",
      entity: { entity: "room_member", value: member("a:b", "c", 2) },
    }),
  ]);

  expect(state.rooms["room-1"]?.name).toBe("Renamed room");
  expect(state.rooms["room-1"]?.revision).toBe(3);
  expect(state.roomMembers[roomMemberKey("a:b", "c")]).toBeUndefined();
  expect(state.roomMembers[roomMemberKey("a", "b:c")]?.revision).toBe(1);
  expect(state.roomMessages["msg-2"]?.seq).toBe(2);
  expect(state.roomMessages["msg-2"]?.publicationStatus).toBe("interrupted");
  expect(state.roomMessages["msg-2"]?.bodyText).toBe("Partial stopped");
  expect(state.recipientDeliveries["del-versioned"]).toBeUndefined();
  expect(state.watermarks["recipient_delivery:del-versioned"]).toBe(5);
});

it("triggers authoritative snapshot resync without advancing cursor on higher-revision anomalous Room message status and matches full snapshot", () => {
  const roomMessage = (input: {
    readonly revision: number;
    readonly publicationStatus: "publishing" | "committed" | "interrupted" | "deleted";
    readonly bodyText: string;
  }) =>
    decodeRoomMessage({
      messageId: "msg-anomalous",
      roomId: "room-1",
      seq: 2,
      author: { kind: "bot", botId: "bot-1" },
      sourceId: "src-msg-anomalous",
      revision: input.revision,
      publicationStatus: input.publicationStatus,
      replyToMessageId: null,
      mentions: [],
      bodyText: input.bodyText,
      nativeSource: { threadId: "thread-room-1", runId: "run-1", messageId: null },
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const interrupted = roomMessage({
    revision: 3,
    publicationStatus: "interrupted",
    bodyText: "Partial stopped",
  });
  const staleLower = roomMessage({
    revision: 2,
    publicationStatus: "publishing",
    bodyText: "Old partial",
  });
  const higherCommitted = roomMessage({
    revision: 4,
    publicationStatus: "committed",
    bodyText: "Authoritative committed body",
  });

  const afterStale = foldDomainProjectionStream([
    snapshot(7, { roomMessages: [interrupted] }),
    delta(8, { kind: "upsert", entity: { entity: "room_message", value: staleLower } }),
  ]);
  expect(afterStale.resync).toBeNull();
  expect(afterStale.cursor).toEqual(cursor(8));
  expect(afterStale.roomMessages["msg-anomalous"]).toEqual(interrupted);

  // Higher revision with disallowed status transition must NOT be skipped as stale and must NOT advance cursor.
  const resynced = applyDomainProjectionStreamItem(
    afterStale,
    delta(9, { kind: "upsert", entity: { entity: "room_message", value: higherCommitted } }),
  );
  expect(resynced.resync).toEqual({ reason: "gap" });
  expect(resynced.replaying).toBe(false);
  expect(resynced.cursor).toEqual(cursor(8));
  expect(resynced.roomMessages["msg-anomalous"]).toEqual(interrupted);
  expect(domainProjectionSubscribeRequest(resynced)).toEqual({ after: null });

  // Deltas arriving while awaiting snapshot are held without advancing cursor.
  const held = applyDomainProjectionStreamItem(
    resynced,
    delta(10, { kind: "upsert", entity: { entity: "bot", value: bot(2) } }),
  );
  expect(held).toBe(resynced);

  // Authoritative snapshot replaces state and matches a fresh full snapshot identically.
  const authoritativeSnapshot = snapshot(9, { roomMessages: [higherCommitted] });
  const recovered = applyDomainProjectionStreamItem(held, authoritativeSnapshot);
  const fresh = foldDomainProjectionStream([authoritativeSnapshot]);
  expect(recovered).toEqual(fresh);
  expect(recovered.roomMessages["msg-anomalous"]?.publicationStatus).toBe("committed");
  expect(recovered.roomMessages["msg-anomalous"]?.revision).toBe(4);

  // Also verify committed -> publishing and deleted -> committed higher-revision anomalies trigger resync.
  for (const [before, after] of [
    [
      roomMessage({ revision: 2, publicationStatus: "committed", bodyText: "Final" }),
      roomMessage({ revision: 3, publicationStatus: "publishing", bodyText: "Regressed" }),
    ],
    [
      roomMessage({ revision: 2, publicationStatus: "deleted", bodyText: "" }),
      roomMessage({ revision: 3, publicationStatus: "committed", bodyText: "Resurrected" }),
    ],
  ] as const) {
    const base = foldDomainProjectionStream([snapshot(1, { roomMessages: [before] })]);
    const anomaly = applyDomainProjectionStreamItem(
      base,
      delta(2, { kind: "upsert", entity: { entity: "room_message", value: after } }),
    );
    expect(anomaly.resync).toEqual({ reason: "gap" });
    expect(anomaly.cursor).toEqual(cursor(1));
    expect(anomaly.roomMessages["msg-anomalous"]).toEqual(before);
  }

  // Conflicting status at the same revision across snapshot pages also fails closed into resync.
  const page0 = snapshot(12, {
    roomMessages: [
      roomMessage({ revision: 4, publicationStatus: "interrupted", bodyText: "Page 0" }),
    ],
  });
  const page1 = snapshot(12, { roomMessages: [higherCommitted] });
  if (page0.kind !== "snapshot" || page1.kind !== "snapshot") throw new Error("Expected snapshot");
  const conflictingPages = foldDomainProjectionStream(
    [
      { ...page0, page: 0, last: false },
      { ...page1, page: 1, last: true },
    ],
    afterStale,
  );
  expect(conflictingPages.resync).toEqual({ reason: "gap" });
  expect(conflictingPages.cursor).toEqual(cursor(8));
});

it("accepts server-authoritative native_accepted to rejected transitions on versioned Room deliveries", () => {
  const delivery = (input: {
    readonly status:
      | "accepted"
      | "dispatching"
      | "native_accepted"
      | "rejected"
      | "unknown"
      | "cancelled";
    readonly version: number;
    readonly retryCount?: number;
  }) =>
    decodeRecipientDelivery({
      deliveryId: "del-auth-1",
      roomId: "room-1",
      messageId: "msg-1",
      messageRevision: 1,
      recipientBotId: "bot-1",
      bindingId: "bind-room-1",
      frozenInput: {
        bindingGeneration: 1,
        modelSelection: { instanceId: "pi", model: "local/model", effort: null },
        sources: [{ sourceId: "src-msg-1", revision: 1 }],
      },
      commandId: "cmd-del-auth-1",
      status: input.status,
      nativeAcceptance:
        input.status === "native_accepted" ? { threadId: "thread-room-1", runId: "run-1" } : null,
      retryCount: input.retryCount ?? 0,
      version: input.version,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

  const state = foldDomainProjectionStream([
    snapshot(1, {
      recipientDeliveries: [delivery({ status: "native_accepted", version: 2 })],
    }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ status: "rejected", version: 3 }),
      },
    }),
    delta(3, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: delivery({ status: "accepted", version: 4, retryCount: 1 }),
      },
    }),
  ]);

  expect(state.resync).toBeNull();
  expect(state.cursor?.sequence).toBe(3);
  expect(state.recipientDeliveries["del-auth-1"]?.status).toBe("accepted");
  expect(state.recipientDeliveries["del-auth-1"]?.version).toBe(4);
  expect(state.recipientDeliveries["del-auth-1"]?.retryCount).toBe(1);

  const regressed = applyDomainProjectionStreamItem(
    state,
    delta(4, {
      kind: "upsert",
      entity: { entity: "recipient_delivery", value: delivery({ status: "rejected", version: 5 }) },
    }),
  );
  expect(regressed.resync).toEqual({ reason: "gap" });
  expect(regressed.cursor).toEqual(state.cursor);
});

it("transitions into explicit resync without advancing cursor on immutable Room identity or schema violations", () => {
  const baseDelivery = decodeRecipientDelivery({
    deliveryId: "del-immutable",
    roomId: "room-1",
    messageId: "msg-1",
    messageRevision: 1,
    recipientBotId: "bot-1",
    bindingId: "bind-room-1",
    frozenInput: {
      bindingGeneration: 1,
      modelSelection: { instanceId: "pi", model: "local/model", effort: null },
      sources: [{ sourceId: "src-msg-1", revision: 1 }],
    },
    commandId: "cmd-1",
    status: "accepted",
    nativeAcceptance: null,
    version: 1,
    retryCount: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const malformed = snapshot(2, { recipientDeliveries: [baseDelivery] });
  if (malformed.kind !== "snapshot") throw new Error("Expected a snapshot");
  const missingVersion = applyDomainProjectionStreamItem(
    foldDomainProjectionStream([snapshot(1, {})]),
    {
      ...malformed,
      snapshot: {
        ...malformed.snapshot,
        recipientDeliveries: [{ ...baseDelivery, version: undefined } as never],
      },
    },
  );
  expect(missingVersion.resync).toEqual({ reason: "gap" });
  expect(missingVersion.cursor?.sequence).toBe(1);
  expect(missingVersion.recipientDeliveries).toEqual({});

  const mismatchedMessage = foldDomainProjectionStream([
    snapshot(1, { recipientDeliveries: [baseDelivery] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: { ...baseDelivery, messageId: "msg-tampered", version: 2 },
      },
    }),
  ]);
  expect(mismatchedMessage.resync).toEqual({ reason: "gap" });
  expect(mismatchedMessage.cursor?.sequence).toBe(1);
  expect(mismatchedMessage.recipientDeliveries["del-immutable"]?.messageId).toBe("msg-1");

  const mismatchedRoom = foldDomainProjectionStream([
    snapshot(1, { recipientDeliveries: [baseDelivery] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: { ...baseDelivery, roomId: "room-other", version: 2 },
      },
    }),
  ]);
  expect(mismatchedRoom.resync).toEqual({ reason: "gap" });
  expect(mismatchedRoom.cursor?.sequence).toBe(1);

  const mismatchedBot = foldDomainProjectionStream([
    snapshot(1, { recipientDeliveries: [baseDelivery] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "recipient_delivery",
        value: { ...baseDelivery, recipientBotId: "bot-other", version: 2 },
      },
    }),
  ]);
  expect(mismatchedBot.resync).toEqual({ reason: "gap" });
  expect(mismatchedBot.cursor?.sequence).toBe(1);

  const baseMessage = decodeRoomMessage({
    messageId: "msg-1",
    roomId: "room-1",
    seq: 2,
    author: { kind: "bot", botId: "bot-1" },
    sourceId: "src-msg-1",
    revision: 1,
    publicationStatus: "publishing",
    replyToMessageId: null,
    mentions: [],
    bodyText: "hello",
    nativeSource: { threadId: "thread-room-1", runId: "run-1", messageId: null },
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const corruptedSeq = foldDomainProjectionStream([
    snapshot(1, { roomMessages: [baseMessage] }),
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "room_message",
        value: { ...baseMessage, seq: 99, revision: 2 },
      },
    }),
  ]);
  expect(corruptedSeq.resync).toEqual({ reason: "gap" });
  expect(corruptedSeq.cursor?.sequence).toBe(1);
  expect(corruptedSeq.roomMessages["msg-1"]?.seq).toBe(2);

  const malformedItemState = applyDomainProjectionStreamItem(
    foldDomainProjectionStream([snapshot(1, {})]),
    {
      kind: "delta",
      delta: {
        cursor: cursor(2),
        event: {
          eventId: "evt-invalid" as never,
          requestId: null,
          occurredAt: timestamp as never,
          change: {
            kind: "upsert",
            entity: {
              entity: "binding",
              value: {
                ...binding(1),
                kind: "bot_main",
                conversationId: null,
              } as never,
            },
          },
        },
      },
    },
  );
  expect(malformedItemState.resync).toEqual({ reason: "gap" });
  expect(malformedItemState.cursor?.sequence).toBe(1);
});

it("rebuilds a Room queue when visibility changes even without a binding event", () => {
  const room = decodeRoom({
    roomId: "room-1",
    conversationId: "conversation-1",
    name: "Room",
    coordinatorBotId: "bot-2",
    projectId: "project-1",
    nextSeq: 1,
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const member = decodeRoomMember({
    roomId: room.roomId,
    botId: "bot-1",
    status: "active",
    revision: 1,
    joinedAt: timestamp,
    removedAt: null,
    updatedAt: timestamp,
  });
  const scoped = decodeBinding({ ...binding(1), kind: "room_member", projectId: room.projectId });
  const pointer = decodeCurrent({
    ...currentBinding(1),
    scope: {
      kind: "room_member",
      roomId: room.roomId,
      botId: member.botId,
      scopeProjectId: room.projectId,
    },
  });
  const initial = foldDomainProjectionStream([
    snapshot(1, {
      bots: [bot(1)],
      rooms: [room],
      roomMembers: [member],
      grants: [grant(1)],
      bindings: [scoped],
      currentBindings: [pointer],
    }),
  ]);
  expect(selectThreadQueueRuns(initial, scoped.threadId)).toEqual([]);
  expect(selectThreadQueueRuns({ ...initial, grants: {} }, scoped.threadId)).toEqual([]);
  const queued = applyDomainProjectionStreamItem(
    initial,
    delta(2, {
      kind: "upsert",
      entity: {
        entity: "execution_run",
        value: {
          version: 2,
          run: {
            id: "run-1",
            threadId: scoped.threadId,
            ordinal: 1,
            providerThreadId: null,
            userMessageId: "message-1",
            activeAttemptId: null,
            status: "queued",
            requestedAt: timestamp,
            startedAt: null,
          },
        },
      },
    }),
  );
  expect(selectThreadQueueRuns(queued, scoped.threadId)).toHaveLength(1);
  for (const entity of [
    { entity: "grant", value: grant(2) },
    { entity: "room", value: { ...room, projectId: null, revision: 2 } },
    {
      entity: "room_member",
      value: { ...member, status: "removed", removedAt: timestamp, revision: 2 },
    },
  ]) {
    const revoked = applyDomainProjectionStreamItem(queued, delta(3, { kind: "upsert", entity }));
    expect(revoked.resync).toEqual({ reason: "gap" });
    expect(revoked.cursor).toEqual(cursor(2));
    expect(revoked.executionRuns).toEqual({});
    expect(selectThreadQueueRuns(revoked, scoped.threadId)).toBeNull();
    expect(domainProjectionSubscribeRequest(revoked)).toEqual({ after: null });
    if (entity.entity === "grant") {
      const authoritative = snapshot(3, {
        bots: [bot(1)],
        rooms: [room],
        roomMembers: [member],
        grants: [grant(2)],
        bindings: [scoped],
        currentBindings: [pointer],
      });
      const recovered = applyDomainProjectionStreamItem(revoked, authoritative);
      const fresh = foldDomainProjectionStream([authoritative]);
      expect(recovered).toEqual(fresh);
      expect(selectThreadQueueRuns(recovered, scoped.threadId)).toBeNull();
    }
  }
  const hidden = { ...initial, roomMembers: {} };
  expect(selectThreadQueueRuns(hidden, scoped.threadId)).toBeNull();
  const rejoined = applyDomainProjectionStreamItem(
    hidden,
    delta(3, {
      kind: "upsert",
      entity: { entity: "room_member", value: { ...member, revision: 2 } },
    }),
  );
  expect(rejoined.resync).toEqual({ reason: "gap" });
});
