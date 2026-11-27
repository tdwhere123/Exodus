import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  PositiveInt, ProjectId, ProviderInstanceId, RunAttemptId, RunId, ThreadId, BindingId, Bot, BotId, Conversation, ConversationId, DeliveryId, EntityVersion, ExecutionBindingProjection, Revision, RoomId, SourceId, } from "@exodus/contracts/protocol/identity";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  DomainProjectionStreamItem, ProjectionCursor, } from "@exodus/contracts/protocol/projection";
import {
  MessageId, RecipientDelivery, Room, RoomAddMemberCommand, RoomCancelDeliveryCommand, RoomChangeCoordinatorCommand, RoomCommand, RoomCreateCommand, RoomMember, RoomMessage, RoomRemoveMemberCommand, RoomRenameCommand, RoomRetryDeliveryCommand, RoomSendMessageCommand, RoomSetProjectCommand, RoomStopMemberRunCommand, } from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import { canCancelDelivery, canRetryDelivery, selectActiveRoomMembers, selectDeliveriesForMessage, selectRoomById, selectRoomCoordinator, selectRoomDeliveriesByMember, selectRoomTimelineMessages, selectRooms } from "../../../src/conversation/room/selectors.ts";
import { applyDomainProjectionStreamItem, emptyDomainProjectionState, foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";
import { makeAddRoomMemberEnvelope, makeCancelRoomDeliveryEnvelope, makeChangeRoomCoordinatorEnvelope, makeCreateRoomEnvelope, makeRemoveRoomMemberEnvelope, makeRenameRoomEnvelope, makeRetryRoomDeliveryEnvelope, makeRoomClearMemberQueueEnvelope, makeRoomResumeMemberQueueEnvelope, makeSendRoomMessageEnvelope, makeSetRoomProjectEnvelope, makeStopRoomMemberRunEnvelope } from "../../../src/conversation/room/envelopes.ts";

const t1 = "2026-11-26T00:00:00.000Z";
const t2 = "2026-11-26T00:01:00.000Z";
const t3 = "2026-11-26T00:02:00.000Z";

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeRoomCommand = Schema.decodeUnknownSync(RoomCommand);
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeBot = Schema.decodeUnknownSync(Bot);
const decodeConversation = Schema.decodeUnknownSync(Conversation);
const decodeBinding = Schema.decodeUnknownSync(ExecutionBindingProjection);
const decodeRoom = Schema.decodeUnknownSync(Room);
const decodeRoomMember = Schema.decodeUnknownSync(RoomMember);
const decodeRoomMessage = Schema.decodeUnknownSync(RoomMessage);
const decodeDelivery = Schema.decodeUnknownSync(RecipientDelivery);

const room1 = RoomId.make("room-1");
const room2 = RoomId.make("room-2");
const conv1 = ConversationId.make("conv-room-1");
const botMain = BotId.make("bot-main");
const botReviewer = BotId.make("bot-reviewer");
const botPlanner = BotId.make("bot-planner");
const botArchived = BotId.make("bot-archived");
const project1 = ProjectId.make("proj-1");
const msg1 = MessageId.make("msg-1");
const msg2 = MessageId.make("msg-2");
const msg3 = MessageId.make("msg-3");
const msg4 = MessageId.make("msg-4");
const del1 = DeliveryId.make("del-1");
const del2 = DeliveryId.make("del-2");
const del3 = DeliveryId.make("del-3");
const del4 = DeliveryId.make("del-4");
const del5 = DeliveryId.make("del-5");
const del6 = DeliveryId.make("del-6");

const makeBotFixture = (
  botId: BotId,
  lifecycle: "active" | "archived" = "active",
  isMain = false,
) =>
  decodeBot({
    botId,
    name: `Bot ${botId}`,
    avatar: null,
    identityColor: "sage",
    defaultModel: {
      instanceId: ProviderInstanceId.make("pi"),
      model: "anthropic/claude-sonnet",
      effort: "medium",
    },
    lifecycle,
    deletionBarrierAt: null,
    isMain,
    version: 1,
    createdAt: t1,
    updatedAt: t1,
  });

const makeDeliveryFixture = (input: {
  readonly deliveryId: DeliveryId;
  readonly roomId?: RoomId;
  readonly messageId: MessageId;
  readonly recipientBotId?: BotId;
  readonly bindingId: BindingId;
  readonly status: RecipientDelivery["status"];
  readonly version?: number;
  readonly retryCount?: number;
  readonly createdAt?: string;
}) =>
  decodeDelivery({
    deliveryId: input.deliveryId,
    ...(input.roomId === undefined ? {} : { roomId: input.roomId }),
    messageId: input.messageId,
    messageRevision: 1,
    ...(input.recipientBotId === undefined ? {} : { recipientBotId: input.recipientBotId }),
    bindingId: input.bindingId,
    frozenInput: {
      bindingGeneration: 1,
      modelSelection: {
        instanceId: ProviderInstanceId.make("pi"),
        model: "anthropic/claude-sonnet",
        effort: "medium",
      },
      sources: [{ sourceId: SourceId.make(`src-${input.messageId}`), revision: 1 }],
    },
    commandId: `cmd-${input.deliveryId}`,
    status: input.status,
    nativeAcceptance:
      input.status === "native_accepted" || input.status === "cancelled"
        ? { threadId: ThreadId.make("thread-room-1"), runId: RunId.make("run-1") }
        : null,
    errorCode: input.status === "rejected" ? "model_unready" : null,
    errorMessage: input.status === "rejected" ? "Provider offline" : null,
    ...(input.retryCount === undefined ? {} : { retryCount: input.retryCount }),
    ...(input.version === undefined ? {} : { version: input.version }),
    ...(input.createdAt === undefined
      ? {}
      : { createdAt: input.createdAt, updatedAt: input.createdAt }),
  });

it("builds queue commands for one Room member", () => {
  const requestId = "room-control";
  const payload = { roomId: RoomId.make("room-1"), botId: botMain, expectedPauseVersion: 2 };
  expect(makeRoomResumeMemberQueueEnvelope({ requestId, ...payload })).toEqual({
    requestId, command: "room.resumeMemberQueue", payload,
  });
  expect(makeRoomClearMemberQueueEnvelope({ requestId, ...payload })).toEqual({
    requestId, command: "room.clearMemberQueue", payload,
  });
  expect(() => makeRoomClearMemberQueueEnvelope({ requestId, ...payload, expectedPauseVersion: 0 })).toThrow();
});

describe("Exodus Room client-runtime envelopes and selectors", () => {
  it("builds valid Room command envelopes and binds dispatch to operate permission", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates Room dispatch metadata"),
        ),
      ),
    );

    const envelopes = [
      makeCreateRoomEnvelope({
        requestId: "req-create",
        name: "  Architecture Lounge  ",
        coordinatorBotId: botMain,
        memberBotIds: [botMain, botReviewer],
        projectId: project1,
      }),
      makeRenameRoomEnvelope({
        requestId: "req-rename",
        roomId: room1,
        name: "Design Review",
        expectedRevision: Revision.make(1),
      }),
      makeAddRoomMemberEnvelope({
        requestId: "req-add-member",
        roomId: room1,
        botId: botPlanner,
        expectedRevision: Revision.make(2),
      }),
      makeRemoveRoomMemberEnvelope({
        requestId: "req-remove-member",
        roomId: room1,
        botId: botMain,
        expectedRevision: Revision.make(3),
        successorCoordinatorBotId: botReviewer,
      }),
      makeChangeRoomCoordinatorEnvelope({
        requestId: "req-change-coord",
        roomId: room1,
        coordinatorBotId: botPlanner,
        expectedRevision: Revision.make(4),
      }),
      makeSetRoomProjectEnvelope({
        requestId: "req-set-project",
        roomId: room1,
        projectId: null,
        expectedRevision: Revision.make(5),
      }),
      makeSendRoomMessageEnvelope({
        requestId: "req-send",
        roomId: room1,
        text: "Please inspect src/index.ts",
        mentions: [
          { kind: "bot", botId: botReviewer, label: "@Reviewer" },
          { kind: "resource", resourceKind: "file", path: "src/index.ts" },
        ],
        replyToMessageId: msg1,
        heldQueueDispositions: [
          {
            botId: botReviewer,
            bindingId: BindingId.make("binding-reviewer"),
            action: "resume_then_send",
            expectedPauseVersion: PositiveInt.make(3),
          },
        ],
      }),
      makeRetryRoomDeliveryEnvelope({
        requestId: "req-retry",
        roomId: room1,
        deliveryId: del1,
        expectedVersion: EntityVersion.make(2),
      }),
      makeCancelRoomDeliveryEnvelope({
        requestId: "req-cancel",
        roomId: room1,
        deliveryId: del2,
        expectedVersion: EntityVersion.make(1),
      }),
      makeStopRoomMemberRunEnvelope({
        requestId: "req-stop",
        roomId: room1,
        botId: botReviewer,
        runId: RunId.make("run-reviewer-1"),
        runAttemptVersion: RunAttemptId.make("attempt-1"),
        reason: "Stop requested by user",
      }),
    ];

    expect(envelopes.map((item) => item.command)).toEqual([
      RoomCreateCommand,
      RoomRenameCommand,
      RoomAddMemberCommand,
      RoomRemoveMemberCommand,
      RoomChangeCoordinatorCommand,
      RoomSetProjectCommand,
      RoomSendMessageCommand,
      RoomRetryDeliveryCommand,
      RoomCancelDeliveryCommand,
      RoomStopMemberRunCommand,
    ]);

    for (const envelope of envelopes) {
      expect(decodeEnvelope(envelope)).toEqual(envelope);
      expect(decodeRoomCommand(envelope)).toBeDefined();
      expect(dispatch.requiredScopes(envelope)).toEqual([AuthOrchestrationOperateScope]);
    }

    expect(envelopes[0]?.payload).toMatchObject({ name: "Architecture Lounge" });
    expect("expectedVersion" in envelopes[1]!).toBe(false);
    expect(envelopes[1]?.payload).toMatchObject({ expectedRevision: 1 });
    expect("expectedVersion" in envelopes[9]!).toBe(false);
    expect(envelopes[6]?.payload).toMatchObject({
      heldQueueDispositions: [
        {
          botId: botReviewer,
          bindingId: "binding-reviewer",
          action: "resume_then_send",
          expectedPauseVersion: 3,
        },
      ],
    });
    expect(envelopes[9]?.payload).toMatchObject({ expectedVersion: "attempt-1" });

    expect(() => makeCreateRoomEnvelope({ requestId: "req-bad", name: "   " })).toThrow();
  });

  it("selects ordered Rooms, active members, and coordinator validity", () => {
    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 1 }),
          bots: [
            makeBotFixture(botMain, "active", true),
            makeBotFixture(botReviewer, "active"),
            makeBotFixture(botPlanner, "active"),
            makeBotFixture(botArchived, "archived"),
          ],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          rooms: [
            decodeRoom({
              roomId: room2,
              conversationId: ConversationId.make("conv-room-2"),
              name: "Later Room",
              coordinatorBotId: botArchived,
              projectId: null,
              nextSeq: 1,
              revision: 1,
              createdAt: t2,
              updatedAt: t2,
            }),
            decodeRoom({
              roomId: room1,
              conversationId: conv1,
              name: "Primary Room",
              coordinatorBotId: botMain,
              projectId: project1,
              nextSeq: 4,
              revision: 2,
              createdAt: t1,
              updatedAt: t2,
            }),
          ],
          roomMembers: [
            decodeRoomMember({
              roomId: room1,
              botId: botReviewer,
              status: "active",
              revision: 1,
              joinedAt: t2,
              removedAt: null,
              updatedAt: t2,
            }),
            decodeRoomMember({
              roomId: room1,
              botId: botMain,
              status: "active",
              revision: 1,
              joinedAt: t1,
              removedAt: null,
              updatedAt: t1,
            }),
            decodeRoomMember({
              roomId: room1,
              botId: botPlanner,
              status: "removed",
              revision: 2,
              joinedAt: t1,
              removedAt: t3,
              updatedAt: t3,
            }),
            decodeRoomMember({
              roomId: room2,
              botId: botArchived,
              status: "active",
              revision: 1,
              joinedAt: t2,
              removedAt: null,
              updatedAt: t2,
            }),
          ],
        },
      }),
    );

    expect(selectRooms(state).map((room) => room.roomId)).toEqual([room1, room2]);
    expect(selectRoomById(state, room1)?.name).toBe("Primary Room");
    expect(selectRoomById(state, RoomId.make("missing"))).toBeUndefined();
    expect(selectActiveRoomMembers(state, room1).map((member) => member.botId)).toEqual([
      botMain,
      botReviewer,
    ]);

    const coord1 = selectRoomCoordinator(state, room1);
    expect(coord1?.botId).toBe(botMain);
    expect(coord1?.isValid).toBe(true);

    const coord2 = selectRoomCoordinator(state, room2);
    expect(coord2?.botId).toBe(botArchived);
    expect(coord2?.isValid).toBe(false);

    expect(selectRoomCoordinator(state, RoomId.make("missing"))).toBeNull();
  });

  it("keeps Room timeline strictly ordered by seq across out-of-order completion, author interruption, deletion, and reconnect replays", () => {
    const userMsg = decodeRoomMessage({
      messageId: msg1,
      roomId: room1,
      seq: 1,
      author: { kind: "user" },
      sourceId: "src-1",
      revision: 1,
      publicationStatus: "committed",
      replyToMessageId: null,
      mentions: [
        { kind: "bot", botId: botReviewer },
        { kind: "bot", botId: botPlanner },
      ],
      bodyText: "Compare both options",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });
    const reviewerReplyStart = decodeRoomMessage({
      messageId: msg2,
      roomId: room1,
      seq: 2,
      author: { kind: "bot", botId: botReviewer },
      sourceId: "src-2",
      revision: 1,
      publicationStatus: "publishing",
      replyToMessageId: msg1,
      mentions: [],
      bodyText: "Starting review...",
      nativeSource: { threadId: "thread-reviewer", runId: "run-r", messageId: null },
      createdAt: t2,
      updatedAt: t2,
    });
    const plannerReplyStart = decodeRoomMessage({
      messageId: msg3,
      roomId: room1,
      seq: 3,
      author: { kind: "bot", botId: botPlanner },
      sourceId: "src-3",
      revision: 1,
      publicationStatus: "publishing",
      replyToMessageId: msg1,
      mentions: [],
      bodyText: "",
      nativeSource: { threadId: "thread-planner", runId: "run-p", messageId: null },
      createdAt: t2,
      updatedAt: t2,
    });
    const deletedMsg = decodeRoomMessage({
      messageId: msg4,
      roomId: room1,
      seq: 4,
      author: { kind: "system" },
      sourceId: "src-4",
      revision: 2,
      publicationStatus: "deleted",
      replyToMessageId: null,
      mentions: [],
      bodyText: "Removed notice",
      nativeSource: null,
      createdAt: t3,
      updatedAt: t3,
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
      bodyText: "Other room message",
      nativeSource: null,
      createdAt: t1,
      updatedAt: t1,
    });

    const state = foldDomainProjectionStream([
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
          roomMessages: [plannerReplyStart, deletedMsg, userMsg, reviewerReplyStart, otherRoomMsg],
        },
      }),
      // Planner (seq 3) finishes before Reviewer (seq 2).
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 11 }),
          event: {
            eventId: "evt-11",
            requestId: null,
            occurredAt: t2,
            change: {
              kind: "upsert",
              entity: {
                entity: "room_message",
                value: {
                  ...plannerReplyStart,
                  revision: 2,
                  publicationStatus: "committed",
                  bodyText: "Planner finished first",
                  updatedAt: t2,
                },
              },
            },
          },
        },
      }),
      // Reviewer (seq 2) streams and is then interrupted on member removal, keeping seq 2 and body.
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 12 }),
          event: {
            eventId: "evt-12",
            requestId: null,
            occurredAt: t3,
            change: {
              kind: "upsert",
              entity: {
                entity: "room_message",
                value: {
                  ...reviewerReplyStart,
                  revision: 2,
                  publicationStatus: "interrupted",
                  bodyText: "Starting review... partial finding",
                  updatedAt: t3,
                },
              },
            },
          },
        },
      }),
      // Duplicate cursor replay on reconnect must be deduplicated without altering order.
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 11 }),
          event: {
            eventId: "evt-11-replay",
            requestId: null,
            occurredAt: t2,
            change: {
              kind: "upsert",
              entity: {
                entity: "room_message",
                value: {
                  ...plannerReplyStart,
                  revision: 1,
                  publicationStatus: "publishing",
                  bodyText: "",
                },
              },
            },
          },
        },
      }),
    ]);

    const timeline = selectRoomTimelineMessages(state, room1);
    expect(
      timeline.map((message) => [message.seq, message.messageId, message.publicationStatus]),
    ).toEqual([
      [1, msg1, "committed"],
      [2, msg2, "interrupted"],
      [3, msg3, "committed"],
      [4, msg4, "deleted"],
    ]);
    expect(timeline[1]?.bodyText).toBe("Starting review... partial finding");
    expect(timeline[2]?.bodyText).toBe("Planner finished first");
  });

  it("projects per-recipient deliveries and enforces retryability and cancellation rules", () => {
    const bindingReviewer = BindingId.make("bind-room-reviewer");
    const bindingPlanner = BindingId.make("bind-room-planner");

    const acceptedDelivery = makeDeliveryFixture({
      deliveryId: del1,
      roomId: room1,
      messageId: msg1,
      recipientBotId: botMain,
      bindingId: BindingId.make("bind-room-main"),
      status: "accepted",
      version: 1,
      createdAt: t1,
    });
    const dispatchingDelivery = makeDeliveryFixture({
      deliveryId: del2,
      roomId: room1,
      messageId: msg1,
      recipientBotId: botReviewer,
      bindingId: bindingReviewer,
      status: "dispatching",
      version: 1,
      createdAt: t1,
    });
    const nativeAcceptedDelivery = makeDeliveryFixture({
      deliveryId: del3,
      roomId: room1,
      messageId: msg1,
      recipientBotId: botPlanner,
      bindingId: bindingPlanner,
      status: "native_accepted",
      version: 2,
      createdAt: t1,
    });
    // Optional roomId and recipientBotId omitted to verify binding/message fallback lookup.
    const rejectedDelivery = makeDeliveryFixture({
      deliveryId: del4,
      messageId: msg2,
      bindingId: bindingReviewer,
      status: "rejected",
      version: 2,
      createdAt: t2,
    });
    const unknownDelivery = makeDeliveryFixture({
      deliveryId: del5,
      roomId: room1,
      messageId: msg2,
      recipientBotId: botPlanner,
      bindingId: bindingPlanner,
      status: "unknown",
      version: 2,
      createdAt: t2,
    });
    const cancelledDelivery = makeDeliveryFixture({
      deliveryId: del6,
      roomId: room1,
      messageId: msg3,
      recipientBotId: botReviewer,
      bindingId: bindingReviewer,
      status: "cancelled",
      version: 2,
      createdAt: t3,
    });

    const state = applyDomainProjectionStreamItem(
      emptyDomainProjectionState,
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 5 }),
          bots: [
            makeBotFixture(botMain, "active", true),
            makeBotFixture(botReviewer, "active"),
            makeBotFixture(botPlanner, "active"),
          ],
          grants: [],
          conversations: [
            decodeConversation({
              conversationId: conv1,
              kind: "room",
              roomId: room1,
              version: 1,
              createdAt: t1,
              updatedAt: t1,
            }),
          ],
          bindings: [
            decodeBinding({
              bindingId: bindingReviewer,
              conversationId: conv1,
              botId: botReviewer,
              kind: "room_member",
              generation: 1,
              projectId: null,
              threadId: ThreadId.make("thread-reviewer"),
              status: "valid",
              invalidationReason: null,
              version: 1,
              createdAt: t1,
              updatedAt: t1,
            }),
          ],
          currentBindings: [],
          rooms: [
            decodeRoom({
              roomId: room1,
              conversationId: conv1,
              name: "Delivery Room",
              coordinatorBotId: botMain,
              projectId: null,
              nextSeq: 4,
              revision: 1,
              createdAt: t1,
              updatedAt: t1,
            }),
          ],
          roomMembers: [
            decodeRoomMember({
              roomId: room1,
              botId: botMain,
              status: "active",
              revision: 1,
              joinedAt: t1,
              removedAt: null,
              updatedAt: t1,
            }),
            decodeRoomMember({
              roomId: room1,
              botId: botReviewer,
              status: "active",
              revision: 1,
              joinedAt: t1,
              removedAt: null,
              updatedAt: t1,
            }),
            decodeRoomMember({
              roomId: room1,
              botId: botPlanner,
              status: "active",
              revision: 1,
              joinedAt: t1,
              removedAt: null,
              updatedAt: t1,
            }),
          ],
          roomMessages: [
            decodeRoomMessage({
              messageId: msg1,
              roomId: room1,
              seq: 1,
              author: { kind: "user" },
              sourceId: "src-1",
              revision: 1,
              publicationStatus: "committed",
              replyToMessageId: null,
              mentions: [],
              bodyText: "Message 1",
              nativeSource: null,
              createdAt: t1,
              updatedAt: t1,
            }),
            decodeRoomMessage({
              messageId: msg2,
              roomId: room1,
              seq: 2,
              author: { kind: "user" },
              sourceId: "src-2",
              revision: 1,
              publicationStatus: "committed",
              replyToMessageId: null,
              mentions: [],
              bodyText: "Message 2",
              nativeSource: null,
              createdAt: t2,
              updatedAt: t2,
            }),
            decodeRoomMessage({
              messageId: msg3,
              roomId: room1,
              seq: 3,
              author: { kind: "user" },
              sourceId: "src-3",
              revision: 1,
              publicationStatus: "committed",
              replyToMessageId: null,
              mentions: [],
              bodyText: "Message 3",
              nativeSource: null,
              createdAt: t3,
              updatedAt: t3,
            }),
          ],
          recipientDeliveries: [
            cancelledDelivery,
            unknownDelivery,
            rejectedDelivery,
            nativeAcceptedDelivery,
            dispatchingDelivery,
            acceptedDelivery,
          ],
        },
      }),
    );

    expect(
      selectDeliveriesForMessage(state, msg1).map((delivery) => [
        delivery.deliveryId,
        delivery.status,
      ]),
    ).toEqual([
      [del1, "accepted"],
      [del3, "native_accepted"],
      [del2, "dispatching"],
    ]);

    expect(
      selectRoomDeliveriesByMember(state, room1, botReviewer).map((delivery) => [
        delivery.deliveryId,
        delivery.status,
      ]),
    ).toEqual([
      [del2, "dispatching"],
      [del4, "rejected"],
      [del6, "cancelled"],
    ]);

    // Retryability: only confirmed rejected deliveries for active members are retryable; unknown must reconcile first.
    expect(canRetryDelivery(acceptedDelivery, state)).toBe(false);
    expect(canRetryDelivery(dispatchingDelivery, state)).toBe(false);
    expect(canRetryDelivery(nativeAcceptedDelivery, state)).toBe(false);
    expect(canRetryDelivery(rejectedDelivery, state)).toBe(true);
    expect(canRetryDelivery(unknownDelivery, state)).toBe(false);
    expect(canRetryDelivery(cancelledDelivery, state)).toBe(false);

    // Removing the recipient member immediately disables retryability.
    const afterRemoval = applyDomainProjectionStreamItem(
      state,
      decodeStreamItem({
        kind: "delta",
        delta: {
          cursor: decodeCursor({ streamId: "stream-1", sequence: 6 }),
          event: {
            eventId: "evt-remove",
            requestId: null,
            occurredAt: t3,
            change: {
              kind: "upsert",
              entity: {
                entity: "room_member",
                value: decodeRoomMember({
                  roomId: room1,
                  botId: botReviewer,
                  status: "removed",
                  revision: 2,
                  joinedAt: t1,
                  removedAt: t3,
                  updatedAt: t3,
                }),
              },
            },
          },
        },
      }),
    );
    expect(canRetryDelivery(rejectedDelivery, afterRemoval)).toBe(false);

    // Cancellation: unstarted accepted/dispatching (and explicitly queued native_accepted) can cancel.
    expect(canCancelDelivery(acceptedDelivery)).toBe(true);
    expect(canCancelDelivery(dispatchingDelivery)).toBe(true);
    expect(canCancelDelivery(nativeAcceptedDelivery)).toBe(false);
    expect(canCancelDelivery(nativeAcceptedDelivery, { nativeRunStatus: "queued" })).toBe(true);
    expect(canCancelDelivery(nativeAcceptedDelivery, { nativeRunStatus: "running" })).toBe(false);
    expect(canCancelDelivery(rejectedDelivery)).toBe(false);
    expect(canCancelDelivery(unknownDelivery)).toBe(false);
    expect(canCancelDelivery(cancelledDelivery)).toBe(false);
  });
});
