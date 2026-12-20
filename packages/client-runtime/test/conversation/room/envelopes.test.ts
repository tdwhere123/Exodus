import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  PositiveInt,
  ProjectId,
  RunAttemptId,
  RunId,
  BindingId,
  BotId,
  DeliveryId,
  EntityVersion,
  Revision,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  MessageId,
  RoomAddMemberCommand,
  RoomCancelDeliveryCommand,
  RoomChangeCoordinatorCommand,
  RoomCommand,
  RoomCreateCommand,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomSetProjectCommand,
  RoomStopMemberRunCommand,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  makeAddRoomMemberEnvelope,
  makeCancelRoomDeliveryEnvelope,
  makeChangeRoomCoordinatorEnvelope,
  makeCreateRoomEnvelope,
  makeRemoveRoomMemberEnvelope,
  makeRenameRoomEnvelope,
  makeRetryRoomDeliveryEnvelope,
  makeRoomClearMemberQueueEnvelope,
  makeRoomResumeMemberQueueEnvelope,
  makeSendRoomMessageEnvelope,
  makeSetRoomProjectEnvelope,
  makeStopRoomMemberRunEnvelope,
} from "../../../src/conversation/room/envelopes.ts";

const decodeEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
const decodeRoomCommand = Schema.decodeUnknownSync(RoomCommand);

const room1 = RoomId.make("room-1");
const botMain = BotId.make("bot-main");
const botReviewer = BotId.make("bot-reviewer");
const botPlanner = BotId.make("bot-planner");
const project1 = ProjectId.make("proj-1");
const msg1 = MessageId.make("msg-1");
const del1 = DeliveryId.make("del-1");
const del2 = DeliveryId.make("del-2");

it("builds queue commands for one Room member", () => {
  const requestId = "room-control";
  const payload = { roomId: RoomId.make("room-1"), botId: botMain, expectedPauseVersion: 2 };
  expect(makeRoomResumeMemberQueueEnvelope({ requestId, ...payload })).toEqual({
    requestId,
    command: "room.resumeMemberQueue",
    payload,
  });
  expect(makeRoomClearMemberQueueEnvelope({ requestId, ...payload })).toEqual({
    requestId,
    command: "room.clearMemberQueue",
    payload,
  });
  expect(() =>
    makeRoomClearMemberQueueEnvelope({ requestId, ...payload, expectedPauseVersion: 0 }),
  ).toThrow();
});

describe("Exodus Room client-runtime envelopes and selectors", () => {
  it("preserves an explicit history-only send and its reply target", () => {
    const payload = { roomId: room1, text: "For later", recordOnly: true, replyToMessageId: msg1 };
    const envelope = makeSendRoomMessageEnvelope({ ...payload, requestId: "record" });
    expect(decodeRoomCommand(envelope).payload).toEqual(payload);
  });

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
});
