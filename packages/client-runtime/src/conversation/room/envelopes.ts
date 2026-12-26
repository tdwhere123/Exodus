import type { ChatAttachment, OrchestrationMessageContext } from "@exodus/contracts/content";
import type {
  ProjectId,
  RunAttemptId,
  RunId,
  BotId,
  DeliveryId,
  EntityVersion,
  Revision,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import {
  AddRoomMemberPayload,
  CancelRoomDeliveryPayload,
  ChangeRoomCoordinatorPayload,
  CreateRoomPayload,
  type DecideRoomInvitationPayload,
  type SetRoomInvitationGrantPayload,
  RoomDecideInvitationCommand,
  RoomSetInvitationGrantCommand,
  RemoveRoomMemberPayload,
  RenameRoomPayload,
  RetryRoomDeliveryPayload,
  ReconcileRoomDeliveryPayload,
  RoomReconcileDeliveryCommand,
  RoomAddMemberCommand,
  RoomCancelDeliveryCommand,
  RoomChangeCoordinatorCommand,
  RoomClearMemberQueueCommand,
  RoomCreateCommand,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomResumeMemberQueueCommand,
  RoomResumeMemberQueuePayload,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomSetProjectCommand,
  RoomStopMemberRunCommand,
  SendRoomMessagePayload,
  SetRoomProjectPayload,
  StopRoomMemberRunPayload,
  type MessageId,
  type RoomMention,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as Schema from "effect/Schema";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

const encodeCreateRoomPayload = Schema.encodeSync(CreateRoomPayload);
const encodeRenameRoomPayload = Schema.encodeSync(RenameRoomPayload);
const encodeAddRoomMemberPayload = Schema.encodeSync(AddRoomMemberPayload);
const encodeRemoveRoomMemberPayload = Schema.encodeSync(RemoveRoomMemberPayload);
const encodeChangeRoomCoordinatorPayload = Schema.encodeSync(ChangeRoomCoordinatorPayload);
const encodeSetRoomProjectPayload = Schema.encodeSync(SetRoomProjectPayload);
const encodeSendRoomMessagePayload = Schema.encodeSync(SendRoomMessagePayload);
const encodeRetryRoomDeliveryPayload = Schema.encodeSync(RetryRoomDeliveryPayload);
const encodeCancelRoomDeliveryPayload = Schema.encodeSync(CancelRoomDeliveryPayload);
const encodeStopRoomMemberRunPayload = Schema.encodeSync(StopRoomMemberRunPayload);

const decodeCreateRoomPayload = Schema.decodeUnknownSync(CreateRoomPayload);
const decodeRenameRoomPayload = Schema.decodeUnknownSync(RenameRoomPayload);
const decodeAddRoomMemberPayload = Schema.decodeUnknownSync(AddRoomMemberPayload);
const decodeRemoveRoomMemberPayload = Schema.decodeUnknownSync(RemoveRoomMemberPayload);
const decodeChangeRoomCoordinatorPayload = Schema.decodeUnknownSync(ChangeRoomCoordinatorPayload);
const decodeSetRoomProjectPayload = Schema.decodeUnknownSync(SetRoomProjectPayload);
const decodeRetryRoomDeliveryPayload = Schema.decodeUnknownSync(RetryRoomDeliveryPayload);
const decodeCancelRoomDeliveryPayload = Schema.decodeUnknownSync(CancelRoomDeliveryPayload);
const decodeStopRoomMemberRunPayload = Schema.decodeUnknownSync(StopRoomMemberRunPayload);
const decodeMemberQueueControl = Schema.decodeUnknownSync(RoomResumeMemberQueuePayload);
const encodeMemberQueueControl = Schema.encodeSync(RoomResumeMemberQueuePayload);

type RoomMemberQueueInput = {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly expectedPauseVersion: number;
};

export const makeRoomResumeMemberQueueEnvelope = ({
  requestId,
  roomId,
  botId,
  expectedPauseVersion,
}: RoomMemberQueueInput) =>
  makeCommandEnvelope<typeof RoomResumeMemberQueueCommand>({
    requestId,
    command: RoomResumeMemberQueueCommand,
    payload: encodeMemberQueueControl(
      decodeMemberQueueControl({ roomId, botId, expectedPauseVersion }),
    ),
  });

export const makeRoomClearMemberQueueEnvelope = ({
  requestId,
  roomId,
  botId,
  expectedPauseVersion,
}: RoomMemberQueueInput) =>
  makeCommandEnvelope<typeof RoomClearMemberQueueCommand>({
    requestId,
    command: RoomClearMemberQueueCommand,
    payload: encodeMemberQueueControl(
      decodeMemberQueueControl({ roomId, botId, expectedPauseVersion }),
    ),
  });

export const makeCreateRoomEnvelope = (input: {
  readonly requestId: string;
  readonly name: string;
  readonly coordinatorBotId?: BotId;
  readonly memberBotIds?: ReadonlyArray<BotId>;
  readonly projectId?: ProjectId | null;
}): CommandEnvelope<typeof RoomCreateCommand> => {
  const decoded = decodeCreateRoomPayload({
    name: input.name,
    ...(input.coordinatorBotId === undefined ? {} : { coordinatorBotId: input.coordinatorBotId }),
    ...(input.memberBotIds === undefined ? {} : { memberBotIds: [...input.memberBotIds] }),
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomCreateCommand,
    payload: encodeCreateRoomPayload(decoded),
  });
};

export const makeRenameRoomEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly name: string;
  readonly expectedRevision: Revision;
}): CommandEnvelope<typeof RoomRenameCommand> => {
  const decoded = decodeRenameRoomPayload({
    roomId: input.roomId,
    name: input.name,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomRenameCommand,
    payload: encodeRenameRoomPayload(decoded),
  });
};

export const makeAddRoomMemberEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly expectedRevision: Revision;
}): CommandEnvelope<typeof RoomAddMemberCommand> => {
  const decoded = decodeAddRoomMemberPayload({
    roomId: input.roomId,
    botId: input.botId,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomAddMemberCommand,
    payload: encodeAddRoomMemberPayload(decoded),
  });
};

export const makeRemoveRoomMemberEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly expectedRevision: Revision;
  readonly successorCoordinatorBotId?: BotId;
}): CommandEnvelope<typeof RoomRemoveMemberCommand> => {
  const decoded = decodeRemoveRoomMemberPayload({
    roomId: input.roomId,
    botId: input.botId,
    expectedRevision: input.expectedRevision,
    ...(input.successorCoordinatorBotId === undefined
      ? {}
      : { successorCoordinatorBotId: input.successorCoordinatorBotId }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomRemoveMemberCommand,
    payload: encodeRemoveRoomMemberPayload(decoded),
  });
};

export const makeChangeRoomCoordinatorEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly coordinatorBotId: BotId;
  readonly expectedRevision: Revision;
}): CommandEnvelope<typeof RoomChangeCoordinatorCommand> => {
  const decoded = decodeChangeRoomCoordinatorPayload({
    roomId: input.roomId,
    coordinatorBotId: input.coordinatorBotId,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomChangeCoordinatorCommand,
    payload: encodeChangeRoomCoordinatorPayload(decoded),
  });
};

export const makeSetRoomProjectEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly projectId: ProjectId | null;
  readonly expectedRevision: Revision;
}): CommandEnvelope<typeof RoomSetProjectCommand> => {
  const decoded = decodeSetRoomProjectPayload({
    roomId: input.roomId,
    projectId: input.projectId,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomSetProjectCommand,
    payload: encodeSetRoomProjectPayload(decoded),
  });
};

export const makeDecideRoomInvitationEnvelope = ({
  requestId,
  ...payload
}: DecideRoomInvitationPayload & { readonly requestId: string }) =>
  makeCommandEnvelope<typeof RoomDecideInvitationCommand>({
    requestId,
    command: RoomDecideInvitationCommand,
    payload,
  });

export const makeSetRoomInvitationGrantEnvelope = ({
  requestId,
  ...payload
}: SetRoomInvitationGrantPayload & { readonly requestId: string }) =>
  makeCommandEnvelope<typeof RoomSetInvitationGrantCommand>({
    requestId,
    command: RoomSetInvitationGrantCommand,
    payload,
  });

export const makeSendRoomMessageEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly text: string;
  readonly recordOnly?: boolean;
  readonly mentions?: ReadonlyArray<RoomMention>;
  readonly replyToMessageId?: MessageId | null;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly composerContext?: OrchestrationMessageContext;
  readonly heldQueueDispositions?: SendRoomMessagePayload["heldQueueDispositions"];
}): CommandEnvelope<typeof RoomSendMessageCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomSendMessageCommand,
    payload: encodeSendRoomMessagePayload({
      roomId: input.roomId,
      text: input.text,
      ...(input.recordOnly === undefined ? {} : { recordOnly: input.recordOnly }),
      ...(input.mentions === undefined ? {} : { mentions: [...input.mentions] }),
      ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
      ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
      ...(input.composerContext === undefined ? {} : { composerContext: input.composerContext }),
      ...(input.heldQueueDispositions === undefined
        ? {}
        : { heldQueueDispositions: input.heldQueueDispositions }),
    }),
  });

const decodeReconcileDelivery = Schema.decodeUnknownSync(ReconcileRoomDeliveryPayload);
const encodeReconcileDelivery = Schema.encodeSync(ReconcileRoomDeliveryPayload);

export const makeReconcileRoomDeliveryEnvelope = ({
  requestId,
  ...payload
}: ReconcileRoomDeliveryPayload & { readonly requestId: string }) =>
  makeCommandEnvelope<typeof RoomReconcileDeliveryCommand>({
    command: RoomReconcileDeliveryCommand,
    requestId,
    payload: encodeReconcileDelivery(decodeReconcileDelivery(payload)),
  });

export const makeRetryRoomDeliveryEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
}): CommandEnvelope<typeof RoomRetryDeliveryCommand> => {
  const decoded = decodeRetryRoomDeliveryPayload({
    roomId: input.roomId,
    deliveryId: input.deliveryId,
    ...(input.expectedVersion === undefined || input.expectedVersion === null
      ? {}
      : { expectedVersion: input.expectedVersion }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomRetryDeliveryCommand,
    payload: encodeRetryRoomDeliveryPayload(decoded),
  });
};

export const makeCancelRoomDeliveryEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
}): CommandEnvelope<typeof RoomCancelDeliveryCommand> => {
  const decoded = decodeCancelRoomDeliveryPayload({
    roomId: input.roomId,
    deliveryId: input.deliveryId,
    ...(input.expectedVersion === undefined || input.expectedVersion === null
      ? {}
      : { expectedVersion: input.expectedVersion }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomCancelDeliveryCommand,
    payload: encodeCancelRoomDeliveryPayload(decoded),
  });
};

export const makeStopRoomMemberRunEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly runAttemptVersion?: RunAttemptId;
  readonly reason?: string;
}): CommandEnvelope<typeof RoomStopMemberRunCommand> => {
  const decoded = decodeStopRoomMemberRunPayload({
    roomId: input.roomId,
    botId: input.botId,
    runId: input.runId,
    ...(input.runAttemptVersion === undefined ? {} : { expectedVersion: input.runAttemptVersion }),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    command: RoomStopMemberRunCommand,
    payload: encodeStopRoomMemberRunPayload(decoded),
  });
};
