import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  CreateRoomPayload,
  CreateRoomResult,
  RecipientDelivery,
  Room,
  RoomAddMemberCommand,
  RoomCancelDeliveryCommand,
  RoomChangeCoordinatorCommand,
  RoomClearMemberQueueCommand,
  RoomCommand,
  RoomCreateCommand,
  RoomCrudCommands,
  RoomMember,
  RoomMention,
  RoomMessage,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomResumeMemberQueueCommand,
  RoomReconcileDeliveryCommand,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomSetProjectCommand,
  RoomDecideInvitationCommand,
  RoomSetInvitationGrantCommand,
  RoomStopMemberRunCommand,
  RoomUserCommands,
  SendRoomMessagePayload,
  extractMentionedBotIds,
} from "@exodus/contracts/conversation";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";

const timestamp = "2026-11-26T00:00:00.000Z";

const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeMember = Schema.decodeUnknownSync(RoomMember);
const decodeMessage = Schema.decodeUnknownSync(RoomMessage);
const decodeMention = Schema.decodeUnknownSync(RoomMention);
const decodeDelivery = Schema.decodeUnknownSync(RecipientDelivery);
const decodeCreatePayload = Schema.decodeUnknownSync(CreateRoomPayload);
const decodeRoomCommand = Schema.decodeUnknownSync(RoomCommand);
const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeReceipt = Schema.decodeUnknownSync(CommandReceipt);

it("preserves a Room message citation identity and rejects an incomplete locator", () => {
  const mention = {
    kind: "resource",
    resourceKind: "source",
    messageRef: { roomId: "room-1", messageId: "old-message" },
  };
  expect(decodeMention(mention)).toEqual(mention);
  expect(() => decodeMention({ ...mention, messageRef: { roomId: "room-1" } })).toThrow();
  expect(() =>
    decodeMention({ ...mention, messageRef: { roomId: "", messageId: "old-message" } }),
  ).toThrow();
});

it.each([
  { command: RoomResumeMemberQueueCommand, result: { resumedRunIds: ["run-1"] } },
  { command: RoomClearMemberQueueCommand, result: { cancelledRunIds: ["run-1"] } },
])("decodes $command with a pause version and a binding-scoped receipt", ({ command, result }) => {
  const recipient = { roomId: "room-1", botId: "bot-1" };
  const envelope = {
    requestId: "request-1",
    command,
    payload: { ...recipient, expectedPauseVersion: 1 },
  };
  expect(decodeEnvelope(envelope)).toEqual(envelope);
  expect(() => decodeEnvelope({ ...envelope, payload: recipient })).toThrow();
  expect(() =>
    decodeEnvelope({ ...envelope, payload: { ...recipient, expectedPauseVersion: 0 } }),
  ).toThrow();
  expect(() =>
    decodeEnvelope({ ...envelope, payload: { ...envelope.payload, bindingId: "spoofed" } }),
  ).toThrow();
  const receipt = {
    requestId: envelope.requestId,
    receiptId: "receipt-1",
    command,
    createdAt: timestamp,
    outcome: {
      kind: "success",
      value: {
        ...recipient,
        bindingId: "binding-1",
        threadId: "thread-1",
        pauseVersion: 2,
        ...result,
      },
    },
  };
  expect(decodeReceipt(receipt)).toEqual(receipt);
});

it("decodes explicit held-queue choices for individual Room bindings", () => {
  const send = {
    roomId: "room-1",
    text: "Continue the discussion",
    heldQueueDispositions: [
      {
        botId: "bot-1",
        bindingId: "binding-1",
        action: "resume_then_send",
        expectedPauseVersion: 2,
      },
      { botId: "bot-2", bindingId: "binding-2", action: "clear_and_send", expectedPauseVersion: 4 },
    ],
  } as const;
  expectRoundTrip(SendRoomMessagePayload, send);
  const decode = Schema.decodeUnknownSync(SendRoomMessagePayload);
  expect(() =>
    decode({
      ...send,
      heldQueueDispositions: [send.heldQueueDispositions[0], send.heldQueueDispositions[0]],
    }),
  ).toThrow();
  expect(() =>
    decode({
      ...send,
      heldQueueDispositions: [{ ...send.heldQueueDispositions[0], expectedPauseVersion: 0 }],
    }),
  ).toThrow();
});

function expectRoundTrip<S extends Schema.Constraint>(
  schema: S & { readonly DecodingServices: never; readonly EncodingServices: never },
  encoded: S["Encoded"],
) {
  expect(Schema.encodeSync(schema)(Schema.decodeUnknownSync(schema)(encoded))).toEqual(encoded);
}

const baseRoom = {
  roomId: "room-1",
  conversationId: "conv-room-1",
  name: "Architecture Lounge",
  coordinatorBotId: "bot-main",
  projectId: null,
  nextSeq: 1,
  revision: 1,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;

const baseMember = {
  roomId: "room-1",
  botId: "bot-main",
  status: "active",
  revision: 1,
  joinedAt: timestamp,
  removedAt: null,
  updatedAt: timestamp,
} as const;

const baseMessage = {
  messageId: "msg-1",
  roomId: "room-1",
  seq: 1,
  author: { kind: "user" },
  sourceId: "src-room-1-msg-1",
  revision: 1,
  publicationStatus: "committed",
  replyToMessageId: null,
  mentions: [
    { kind: "bot", botId: "bot-reviewer", label: "@Reviewer" },
    { kind: "resource", resourceKind: "file", path: "src/index.ts", label: "@src/index.ts" },
  ],
  bodyText: "Please check src/index.ts",
  nativeSource: null,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;

const baseDelivery = {
  deliveryId: "delivery-1",
  roomId: "room-1",
  messageId: "msg-1",
  messageRevision: 1,
  recipientBotId: "bot-reviewer",
  bindingId: "bind-room-reviewer",
  frozenInput: {
    bindingGeneration: 1,
    modelSelection: { instanceId: "pi", model: "anthropic/claude-sonnet", effort: "high" },
    sources: [{ sourceId: "src-room-1-msg-1", revision: 1 }],
    executionSnapshotId: "snap-1",
    allowedSkillIds: ["pi_global:/skills/review/SKILL.md"],
  },
  commandId: "cmd-delivery-1",
  status: "native_accepted",
  nativeAcceptance: { threadId: "thread-reviewer", runId: "run-1" },
  errorCode: null,
  errorMessage: null,
  retryCount: 0,
  version: 2,
  createdAt: timestamp,
  updatedAt: timestamp,
} as const;

describe("Exodus Room contracts", () => {
  it("validates Room, RoomMember, and RoomMessage invariants", () => {
    expectRoundTrip(Room, baseRoom);
    expect(() => decodeRoom({ ...baseRoom, name: "   " })).toThrow();
    expect(() => decodeRoom({ ...baseRoom, nextSeq: 0 })).toThrow();

    expectRoundTrip(RoomMember, baseMember);
    expectRoundTrip(RoomMember, {
      ...baseMember,
      status: "removed",
      revision: 2,
      removedAt: timestamp,
    });
    expect(() => decodeMember({ ...baseMember, removedAt: timestamp })).toThrow();
    expect(() => decodeMember({ ...baseMember, status: "removed", removedAt: null })).toThrow();

    expectRoundTrip(RoomMessage, baseMessage);
    expectRoundTrip(RoomMessage, {
      ...baseMessage,
      messageId: "msg-2",
      seq: 2,
      author: { kind: "bot", botId: "bot-reviewer" },
      sourceId: "src-room-1-msg-2",
      publicationStatus: "publishing",
      replyToMessageId: "msg-1",
      mentions: [],
      bodyText: "",
      nativeSource: { threadId: "thread-reviewer", runId: "run-1", messageId: null },
    });
    expectRoundTrip(RoomMessage, {
      ...baseMessage,
      publicationStatus: "deleted",
      revision: 2,
    });
    expect(() => decodeMessage({ ...baseMessage, seq: 0 })).toThrow();
    expect(() => decodeMessage({ ...baseMessage, author: { kind: "bot" } })).toThrow();
  });

  it("strictly separates Bot mentions from file/resource mentions", () => {
    const botMention = decodeMention({ kind: "bot", botId: "bot-a" });
    const botMentionDup = decodeMention({ kind: "bot", botId: "bot-a", label: "@Alpha" });
    const fileMention = decodeMention({
      kind: "resource",
      resourceKind: "file",
      path: "apps/server/src/index.ts",
    });
    const sourceMention = decodeMention({
      kind: "resource",
      resourceKind: "source",
      sourceRef: { sourceId: "src-1", revision: 1 },
    });

    expect(extractMentionedBotIds([fileMention, botMention, sourceMention, botMentionDup])).toEqual(
      ["bot-a"],
    );
    expect(() => decodeMention({ kind: "resource", resourceKind: "file" })).toThrow();
    expect(() => decodeMention({ kind: "bot", botId: "  " })).toThrow();
  });

  it("validates RecipientDelivery status/nativeAcceptance invariants and Room commands", () => {
    expectRoundTrip(RecipientDelivery, baseDelivery);
    for (const key of [
      "roomId",
      "recipientBotId",
      "retryCount",
      "version",
      "createdAt",
      "updatedAt",
    ]) {
      const partial = Object.fromEntries(
        Object.entries(baseDelivery).filter(([name]) => name !== key),
      );
      expect(() => decodeDelivery(partial), key).toThrow();
    }
    expectRoundTrip(RecipientDelivery, {
      ...baseDelivery,
      status: "rejected",
      nativeAcceptance: null,
      errorCode: "model_unready",
      errorMessage: "Provider unavailable",
    });
    expect(() =>
      decodeDelivery({
        ...baseDelivery,
        status: "accepted",
      }),
    ).toThrow();
    expect(() =>
      decodeDelivery({
        ...baseDelivery,
        status: "native_accepted",
        nativeAcceptance: null,
      }),
    ).toThrow();

    expectRoundTrip(CreateRoomPayload, {
      name: "Project Review",
      coordinatorBotId: "bot-main",
      memberBotIds: ["bot-main", "bot-reviewer"],
      projectId: "proj-1",
    });
    expect(() => decodeCreatePayload({ name: "   " })).toThrow();

    expectRoundTrip(CreateRoomResult, {
      room: baseRoom,
      conversation: {
        conversationId: baseRoom.conversationId,
        kind: "room",
        roomId: baseRoom.roomId,
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      members: [baseMember],
    });

    expect(RoomCrudCommands).toEqual([
      RoomCreateCommand,
      RoomRenameCommand,
      RoomAddMemberCommand,
      RoomRemoveMemberCommand,
      RoomChangeCoordinatorCommand,
      RoomSetProjectCommand,
    ]);
    expect(RoomUserCommands).toEqual([
      RoomCreateCommand,
      RoomRenameCommand,
      RoomAddMemberCommand,
      RoomRemoveMemberCommand,
      RoomChangeCoordinatorCommand,
      RoomSetProjectCommand,
      RoomDecideInvitationCommand,
      RoomSetInvitationGrantCommand,
      RoomSendMessageCommand,
      RoomReconcileDeliveryCommand,
      RoomRetryDeliveryCommand,
      RoomCancelDeliveryCommand,
      RoomStopMemberRunCommand,
      RoomResumeMemberQueueCommand,
      RoomClearMemberQueueCommand,
    ]);

    expectRoundTrip(RoomCommand, {
      requestId: "decide-invitation",
      command: RoomDecideInvitationCommand,
      payload: {
        roomId: "room-1",
        messageId: "message-1",
        recipientBotId: "bot-reviewer",
        decision: "skip",
      },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "allow-invitation",
      command: RoomSetInvitationGrantCommand,
      payload: { roomId: "room-1", botId: "bot-reviewer", expectedRevision: 1, allowance: 2 },
    });
    expect(() =>
      decodeRoomCommand({
        requestId: "invalid-limit",
        command: RoomSetInvitationGrantCommand,
        payload: { roomId: "room-1", botId: "bot-reviewer", expectedRevision: 1, allowance: 0 },
      }),
    ).toThrow();
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-create",
      command: RoomCreateCommand,
      payload: {
        name: "Project Review",
        coordinatorBotId: "bot-main",
        memberBotIds: ["bot-main", "bot-reviewer"],
        projectId: "proj-1",
      },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-rename",
      command: RoomRenameCommand,
      payload: { roomId: "room-1", name: "Renamed", expectedRevision: 1 },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-add",
      command: RoomAddMemberCommand,
      payload: { roomId: "room-1", botId: "bot-2", expectedRevision: 1 },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-remove",
      command: RoomRemoveMemberCommand,
      payload: {
        roomId: "room-1",
        botId: "bot-main",
        expectedRevision: 2,
        successorCoordinatorBotId: "bot-2",
      },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-coord",
      command: RoomChangeCoordinatorCommand,
      payload: { roomId: "room-1", coordinatorBotId: "bot-2", expectedRevision: 3 },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-proj",
      command: RoomSetProjectCommand,
      payload: { roomId: "room-1", projectId: null, expectedRevision: 4 },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-send",
      command: RoomSendMessageCommand,
      payload: {
        roomId: "room-1",
        text: "Review the patch",
        mentions: [{ kind: "bot", botId: "bot-2" }],
        replyToMessageId: "msg-1",
      },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-retry",
      command: RoomRetryDeliveryCommand,
      payload: { roomId: "room-1", deliveryId: "delivery-1", expectedVersion: 1 },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-cancel",
      command: RoomCancelDeliveryCommand,
      payload: { roomId: "room-1", deliveryId: "delivery-1", expectedVersion: 2 },
    });
    expectRoundTrip(RoomCommand, {
      requestId: "req-room-stop",
      command: RoomStopMemberRunCommand,
      payload: { roomId: "room-1", botId: "bot-2", runId: "run-1" },
    });
    expect(() =>
      decodeRoomCommand({
        requestId: "req-room-extra-version",
        command: RoomAddMemberCommand,
        expectedVersion: 1,
        payload: { roomId: "room-1", botId: "bot-2", expectedRevision: 1 },
      }),
    ).toThrow();
    expect(() =>
      decodeRoomCommand({
        requestId: "req-room-actor",
        command: RoomSendMessageCommand,
        payload: {
          roomId: "room-1",
          text: "Review the patch",
          actor: { kind: "user" },
        },
      }),
    ).toThrow();
  });

  it("round-trips Room projection entities in DomainProjectionStreamItem", () => {
    const cursor = { streamId: "stream-room", sequence: 3 } as const;
    const decodedRoom = decodeRoom(baseRoom);
    const decodedMember = decodeMember(baseMember);
    const decodedMessage = decodeMessage(baseMessage);
    const decodedDelivery = decodeDelivery(baseDelivery);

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
        rooms: [decodedRoom],
        roomMembers: [decodedMember],
        roomMessages: [decodedMessage],
        recipientDeliveries: [decodedDelivery],
      },
    });

    const entities = [
      { entity: "room", value: decodedRoom },
      { entity: "room_member", value: decodedMember },
      { entity: "room_message", value: decodedMessage },
      { entity: "recipient_delivery", value: decodedDelivery },
    ] as const;

    for (const entity of entities) {
      expectRoundTrip(DomainProjectionStreamItem, {
        kind: "delta",
        delta: {
          cursor,
          event: {
            eventId: `evt-${entity.entity}`,
            requestId: "req-1",
            occurredAt: timestamp,
            change: { kind: "upsert", entity },
          },
        },
      });
    }

    const keys = [
      { entity: "room", roomId: "room-1" },
      { entity: "room_member", roomId: "room-1", botId: "bot-main" },
      { entity: "room_message", messageId: "msg-1" },
      { entity: "recipient_delivery", deliveryId: "delivery-1" },
    ] as const;

    for (const key of keys) {
      expectRoundTrip(DomainProjectionStreamItem, {
        kind: "delta",
        delta: {
          cursor,
          event: {
            eventId: `rm-${key.entity}`,
            requestId: null,
            occurredAt: timestamp,
            change: { kind: "remove", key, version: 2 },
          },
        },
      });
    }
  });
});
