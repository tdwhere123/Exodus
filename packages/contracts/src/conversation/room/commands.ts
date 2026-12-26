import * as Schema from "effect/Schema";

import { ChatAttachment } from "../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/attachment/composerContext.ts";
import { ExecutionHeldQueueDisposition } from "../../execution/records/threads.ts";
import {
  PositiveInt,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  commandPolicy,
  humanCommandPolicy,
  PermissionDenied,
  TargetInvalidated,
  UnknownOutcome,
  VersionConflict,
} from "../../protocol/command/errors.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { Conversation } from "../../protocol/identity/domain.ts";
import {
  BindingId,
  BotId,
  DeliveryId,
  EntityVersion,
  MessageId,
  Revision,
  RoomId,
} from "../../protocol/identity/ids.ts";
import { RecipientDelivery, Room, RoomMember, RoomMention, RoomMessage } from "./room.ts";

export const RoomCreateCommand = "room.create";
export const RoomRenameCommand = "room.rename";
export const RoomAddMemberCommand = "room.addMember";
export const RoomRemoveMemberCommand = "room.removeMember";
export const RoomChangeCoordinatorCommand = "room.changeCoordinator";
export const RoomSetProjectCommand = "room.setProject";
export const RoomDecideInvitationCommand = "room.decideInvitation";
export const RoomSetInvitationGrantCommand = "room.setInvitationGrant";
export const RoomSendMessageCommand = "room.sendMessage";
export const RoomReconcileDeliveryCommand = "room.reconcileDelivery";
export const RoomRetryDeliveryCommand = "room.retryDelivery";
export const RoomCancelDeliveryCommand = "room.cancelDelivery";
export const RoomStopMemberRunCommand = "room.stopMemberRun";
export const RoomResumeMemberQueueCommand = "room.resumeMemberQueue";
export const RoomClearMemberQueueCommand = "room.clearMemberQueue";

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
  RoomDecideInvitationCommand,
  RoomSetInvitationGrantCommand,
  RoomSendMessageCommand,
  RoomReconcileDeliveryCommand,
  RoomRetryDeliveryCommand,
  RoomCancelDeliveryCommand,
  RoomStopMemberRunCommand,
  RoomResumeMemberQueueCommand,
  RoomClearMemberQueueCommand,
] as const;

export const DecideRoomInvitationPayload = strictCommandStruct({
  roomId: RoomId,
  messageId: MessageId,
  recipientBotId: BotId,
  decision: Schema.Literals(["invite", "skip"]),
});
export type DecideRoomInvitationPayload = typeof DecideRoomInvitationPayload.Type;

export const SetRoomInvitationGrantPayload = strictCommandStruct({
  roomId: RoomId,
  botId: BotId,
  expectedRevision: Revision,
  allowance: Schema.NullOr(PositiveInt),
});
export type SetRoomInvitationGrantPayload = typeof SetRoomInvitationGrantPayload.Type;

export const RoomInvitationDecisionResult = Schema.Union([
  Schema.Struct({ state: Schema.Literal("skipped") }),
  Schema.Struct({
    state: Schema.Literal("accepted"),
    messageId: MessageId,
    deliveryId: DeliveryId,
  }),
]);
export type RoomInvitationDecisionResult = typeof RoomInvitationDecisionResult.Type;

export const CreateRoomPayload = strictCommandStruct({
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

export const RenameRoomPayload = strictCommandStruct({
  roomId: RoomId,
  name: TrimmedNonEmptyString,
  expectedRevision: Revision,
});
export type RenameRoomPayload = typeof RenameRoomPayload.Type;

export const AddRoomMemberPayload = strictCommandStruct({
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

export const RemoveRoomMemberPayload = strictCommandStruct({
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

export const ChangeRoomCoordinatorPayload = strictCommandStruct({
  roomId: RoomId,
  coordinatorBotId: BotId,
  expectedRevision: Revision,
});
export type ChangeRoomCoordinatorPayload = typeof ChangeRoomCoordinatorPayload.Type;

export const SetRoomProjectPayload = strictCommandStruct({
  roomId: RoomId,
  projectId: Schema.NullOr(ProjectId),
  expectedRevision: Revision,
});
export type SetRoomProjectPayload = typeof SetRoomProjectPayload.Type;

export const SendRoomMessagePayload = strictCommandStruct({
  roomId: RoomId,
  text: Schema.String,
  recordOnly: Schema.optionalKey(Schema.Boolean),
  mentions: Schema.optionalKey(Schema.Array(RoomMention)),
  replyToMessageId: Schema.optionalKey(Schema.NullOr(MessageId)),
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  composerContext: Schema.optionalKey(OrchestrationMessageContext),
  heldQueueDispositions: Schema.optionalKey(
    Schema.Array(
      strictCommandStruct({
        botId: BotId,
        bindingId: BindingId,
        ...ExecutionHeldQueueDisposition.fields,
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

export const RoomSendMessageResult = Schema.Struct({
  message: RoomMessage,
  deliveries: Schema.Array(RecipientDelivery),
});
export type RoomSendMessageResult = typeof RoomSendMessageResult.Type;

export const ReconcileRoomDeliveryPayload = strictCommandStruct({
  roomId: RoomId,
  deliveryId: DeliveryId,
  expectedVersion: EntityVersion,
});
export type ReconcileRoomDeliveryPayload = typeof ReconcileRoomDeliveryPayload.Type;

export const RetryRoomDeliveryPayload = strictCommandStruct({
  roomId: RoomId,
  deliveryId: DeliveryId,
  expectedVersion: Schema.optionalKey(EntityVersion),
});
export type RetryRoomDeliveryPayload = typeof RetryRoomDeliveryPayload.Type;

export const CancelRoomDeliveryPayload = strictCommandStruct({
  roomId: RoomId,
  deliveryId: DeliveryId,
  expectedVersion: Schema.optionalKey(EntityVersion),
});
export type CancelRoomDeliveryPayload = typeof CancelRoomDeliveryPayload.Type;

export const StopRoomMemberRunPayload = strictCommandStruct({
  roomId: RoomId,
  botId: BotId,
  runId: RunId,
  expectedVersion: Schema.optionalKey(RunAttemptId),
  reason: Schema.optionalKey(Schema.String),
});
export type StopRoomMemberRunPayload = typeof StopRoomMemberRunPayload.Type;

export const RoomStopMemberRunResult = Schema.Struct({
  roomId: RoomId,
  botId: BotId,
  threadId: ThreadId,
  runId: RunId,
});
export type RoomStopMemberRunResult = typeof RoomStopMemberRunResult.Type;

export const RoomResumeMemberQueuePayload = strictCommandStruct({
  roomId: RoomId,
  botId: BotId,
  expectedPauseVersion: PositiveInt,
});
export type RoomResumeMemberQueuePayload = typeof RoomResumeMemberQueuePayload.Type;

export const RoomClearMemberQueuePayload = RoomResumeMemberQueuePayload;
export type RoomClearMemberQueuePayload = typeof RoomClearMemberQueuePayload.Type;

const RoomMemberQueueResultFields = {
  roomId: RoomId,
  botId: BotId,
  bindingId: BindingId,
  threadId: ThreadId,
  pauseVersion: PositiveInt,
};

export const RoomResumeMemberQueueResult = Schema.Struct({
  ...RoomMemberQueueResultFields,
  resumedRunIds: Schema.Array(RunId),
});
export type RoomResumeMemberQueueResult = typeof RoomResumeMemberQueueResult.Type;

export const RoomClearMemberQueueResult = Schema.Struct({
  ...RoomMemberQueueResultFields,
  cancelledRunIds: Schema.Array(RunId),
});
export type RoomClearMemberQueueResult = typeof RoomClearMemberQueueResult.Type;

export const RoomCommandDescriptors = {
  [RoomCreateCommand]: defineCommandDescriptor({
    command: RoomCreateCommand,
    ...humanCommandPolicy(TargetInvalidated),
    precondition: {},
    payload: CreateRoomPayload,
    result: CreateRoomResult,
  }),
  [RoomRenameCommand]: defineCommandDescriptor({
    command: RoomRenameCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: {},
    payload: RenameRoomPayload,
    result: Room,
  }),
  [RoomAddMemberCommand]: defineCommandDescriptor({
    command: RoomAddMemberCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: {},
    payload: AddRoomMemberPayload,
    result: AddRoomMemberResult,
  }),
  [RoomRemoveMemberCommand]: defineCommandDescriptor({
    command: RoomRemoveMemberCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: {},
    payload: RemoveRoomMemberPayload,
    result: RemoveRoomMemberResult,
  }),
  [RoomChangeCoordinatorCommand]: defineCommandDescriptor({
    command: RoomChangeCoordinatorCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: {},
    payload: ChangeRoomCoordinatorPayload,
    result: Room,
  }),
  [RoomSetProjectCommand]: defineCommandDescriptor({
    command: RoomSetProjectCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: {},
    payload: SetRoomProjectPayload,
    result: Room,
  }),
  [RoomDecideInvitationCommand]: defineCommandDescriptor({
    command: RoomDecideInvitationCommand,
    ...humanCommandPolicy(TargetInvalidated),
    precondition: {},
    payload: DecideRoomInvitationPayload,
    result: RoomInvitationDecisionResult,
  }),
  [RoomSetInvitationGrantCommand]: defineCommandDescriptor({
    command: RoomSetInvitationGrantCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: {},
    payload: SetRoomInvitationGrantPayload,
    result: Room,
  }),
  [RoomSendMessageCommand]: defineCommandDescriptor({
    command: RoomSendMessageCommand,
    ...commandPolicy(TargetInvalidated, PermissionDenied),
    precondition: {},
    payload: SendRoomMessagePayload,
    result: RoomSendMessageResult,
  }),
  [RoomReconcileDeliveryCommand]: defineCommandDescriptor({
    command: RoomReconcileDeliveryCommand,
    ...humanCommandPolicy(TargetInvalidated, VersionConflict),
    precondition: {},
    payload: ReconcileRoomDeliveryPayload,
    result: RecipientDelivery,
  }),
  [RoomRetryDeliveryCommand]: defineCommandDescriptor({
    command: RoomRetryDeliveryCommand,
    ...commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict, UnknownOutcome),
    precondition: {},
    payload: RetryRoomDeliveryPayload,
    result: RecipientDelivery,
  }),
  [RoomCancelDeliveryCommand]: defineCommandDescriptor({
    command: RoomCancelDeliveryCommand,
    ...commandPolicy(TargetInvalidated, VersionConflict, UnknownOutcome),
    precondition: {},
    payload: CancelRoomDeliveryPayload,
    result: RecipientDelivery,
  }),
  [RoomStopMemberRunCommand]: defineCommandDescriptor({
    command: RoomStopMemberRunCommand,
    ...commandPolicy(TargetInvalidated, UnknownOutcome),
    precondition: {},
    payload: StopRoomMemberRunPayload,
    result: RoomStopMemberRunResult,
  }),
  [RoomResumeMemberQueueCommand]: defineCommandDescriptor({
    command: RoomResumeMemberQueueCommand,
    ...commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict, UnknownOutcome),
    precondition: {},
    payload: RoomResumeMemberQueuePayload,
    result: RoomResumeMemberQueueResult,
  }),
  [RoomClearMemberQueueCommand]: defineCommandDescriptor({
    command: RoomClearMemberQueueCommand,
    ...commandPolicy(TargetInvalidated, PermissionDenied, VersionConflict, UnknownOutcome),
    precondition: {},
    payload: RoomClearMemberQueuePayload,
    result: RoomClearMemberQueueResult,
  }),
} as const;

export const RoomCommand = Schema.Union([
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomCreateCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomRenameCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomAddMemberCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomRemoveMemberCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomChangeCoordinatorCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomSetProjectCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomDecideInvitationCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomSetInvitationGrantCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomSendMessageCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomReconcileDeliveryCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomRetryDeliveryCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomCancelDeliveryCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomStopMemberRunCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomResumeMemberQueueCommand]),
  makeCommandEnvelopeSchema(RoomCommandDescriptors[RoomClearMemberQueueCommand]),
]);
export type RoomCommand = typeof RoomCommand.Type;
