import * as Schema from "effect/Schema";

import { ChatAttachment } from "../../content/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/composerContext.ts";
import { OrchestrationV2HeldQueueDisposition } from "../../orchestration/v2/v2ThreadRecords.ts";
import {
  ProjectId,
  RunAttemptId,
  RunId,
  TrimmedNonEmptyString,
} from "../../identity/baseSchemas.ts";
import { Conversation } from "../domain.ts";
import {
  BindingId,
  BotId,
  DeliveryId,
  EntityVersion,
  MessageId,
  Revision,
  RoomId,
} from "../ids.ts";
import { Room, RoomMember, RoomMention } from "./room.ts";

export const RoomCreateCommand = "room.create";
export const RoomRenameCommand = "room.rename";
export const RoomAddMemberCommand = "room.addMember";
export const RoomRemoveMemberCommand = "room.removeMember";
export const RoomChangeCoordinatorCommand = "room.changeCoordinator";
export const RoomSetProjectCommand = "room.setProject";
export const RoomSendMessageCommand = "room.sendMessage";
export const RoomRetryDeliveryCommand = "room.retryDelivery";
export const RoomCancelDeliveryCommand = "room.cancelDelivery";
export const RoomStopMemberRunCommand = "room.stopMemberRun";

export const RoomCrudCommands = [
  RoomCreateCommand,
  RoomRenameCommand,
  RoomAddMemberCommand,
  RoomRemoveMemberCommand,
  RoomChangeCoordinatorCommand,
  RoomSetProjectCommand,
] as const;

export const RoomUserCommands = [
  ...RoomCrudCommands,
  RoomSendMessageCommand,
  RoomRetryDeliveryCommand,
  RoomCancelDeliveryCommand,
  RoomStopMemberRunCommand,
] as const;

export const CreateRoomPayload = Schema.Struct({
  name: TrimmedNonEmptyString,
  coordinatorBotId: Schema.optionalKey(BotId),
  memberBotIds: Schema.optionalKey(Schema.Array(BotId)),
  projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
});
export type CreateRoomPayload = typeof CreateRoomPayload.Type;

export const CreateRoomResult = Schema.Struct({
  room: Room,
  conversation: Conversation,
  members: Schema.Array(RoomMember),
});
export type CreateRoomResult = typeof CreateRoomResult.Type;

export const RenameRoomPayload = Schema.Struct({
  roomId: RoomId,
  name: TrimmedNonEmptyString,
  expectedRevision: Revision,
});
export type RenameRoomPayload = typeof RenameRoomPayload.Type;

export const AddRoomMemberPayload = Schema.Struct({
  roomId: RoomId,
  botId: BotId,
  expectedRevision: Revision,
});
export type AddRoomMemberPayload = typeof AddRoomMemberPayload.Type;

export const AddRoomMemberResult = Schema.Struct({
  room: Room,
  member: RoomMember,
  added: Schema.Boolean,
});
export type AddRoomMemberResult = typeof AddRoomMemberResult.Type;

export const RemoveRoomMemberPayload = Schema.Struct({
  roomId: RoomId,
  botId: BotId,
  expectedRevision: Revision,
  // Required whenever botId is the Room's current coordinator.
  successorCoordinatorBotId: Schema.optionalKey(BotId),
});
export type RemoveRoomMemberPayload = typeof RemoveRoomMemberPayload.Type;

export const RemoveRoomMemberResult = Schema.Struct({
  room: Room,
  member: RoomMember,
  coordinatorChanged: Schema.Boolean,
  invalidatedBindingIds: Schema.Array(BindingId),
});
export type RemoveRoomMemberResult = typeof RemoveRoomMemberResult.Type;

export const ChangeRoomCoordinatorPayload = Schema.Struct({
  roomId: RoomId,
  coordinatorBotId: BotId,
  expectedRevision: Revision,
});
export type ChangeRoomCoordinatorPayload = typeof ChangeRoomCoordinatorPayload.Type;

export const SetRoomProjectPayload = Schema.Struct({
  roomId: RoomId,
  projectId: Schema.NullOr(ProjectId),
  expectedRevision: Revision,
});
export type SetRoomProjectPayload = typeof SetRoomProjectPayload.Type;

export const SendRoomMessagePayload = Schema.Struct({
  roomId: RoomId,
  text: Schema.String,
  mentions: Schema.optionalKey(Schema.Array(RoomMention)),
  replyToMessageId: Schema.optionalKey(Schema.NullOr(MessageId)),
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  composerContext: Schema.optionalKey(OrchestrationMessageContext),
  heldQueueDispositions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        botId: BotId,
        bindingId: BindingId,
        ...OrchestrationV2HeldQueueDisposition.fields,
      }),
    ).check(
      Schema.makeFilter(
        (choices) =>
          new Set(choices.map(({ botId, bindingId }) => JSON.stringify([botId, bindingId])))
            .size === choices.length,
        { message: "Use one held-queue disposition per Room recipient binding." },
      ),
    ),
  ),
});
export type SendRoomMessagePayload = typeof SendRoomMessagePayload.Type;

export const RetryRoomDeliveryPayload = Schema.Struct({
  roomId: RoomId,
  deliveryId: DeliveryId,
  expectedVersion: Schema.optionalKey(EntityVersion),
});
export type RetryRoomDeliveryPayload = typeof RetryRoomDeliveryPayload.Type;

export const CancelRoomDeliveryPayload = Schema.Struct({
  roomId: RoomId,
  deliveryId: DeliveryId,
  expectedVersion: Schema.optionalKey(EntityVersion),
});
export type CancelRoomDeliveryPayload = typeof CancelRoomDeliveryPayload.Type;

export const StopRoomMemberRunPayload = Schema.Struct({
  roomId: RoomId,
  botId: BotId,
  runId: RunId,
  expectedVersion: Schema.optionalKey(RunAttemptId),
  reason: Schema.optionalKey(Schema.String),
});
export type StopRoomMemberRunPayload = typeof StopRoomMemberRunPayload.Type;

export const RoomCommand = Schema.Union([
  Schema.Struct({
    command: Schema.Literal(RoomCreateCommand),
    expectedVersion: Schema.Null,
    payload: CreateRoomPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomRenameCommand),
    expectedVersion: Schema.NullOr(Revision),
    payload: RenameRoomPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomAddMemberCommand),
    expectedVersion: Schema.NullOr(Revision),
    payload: AddRoomMemberPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomRemoveMemberCommand),
    expectedVersion: Schema.NullOr(Revision),
    payload: RemoveRoomMemberPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomChangeCoordinatorCommand),
    expectedVersion: Schema.NullOr(Revision),
    payload: ChangeRoomCoordinatorPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomSetProjectCommand),
    expectedVersion: Schema.NullOr(Revision),
    payload: SetRoomProjectPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomSendMessageCommand),
    expectedVersion: Schema.Null,
    payload: SendRoomMessagePayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomRetryDeliveryCommand),
    expectedVersion: Schema.NullOr(EntityVersion),
    payload: RetryRoomDeliveryPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomCancelDeliveryCommand),
    expectedVersion: Schema.NullOr(EntityVersion),
    payload: CancelRoomDeliveryPayload,
  }),
  Schema.Struct({
    command: Schema.Literal(RoomStopMemberRunCommand),
    expectedVersion: Schema.Null,
    payload: StopRoomMemberRunPayload,
  }),
]);
export type RoomCommand = typeof RoomCommand.Type;
