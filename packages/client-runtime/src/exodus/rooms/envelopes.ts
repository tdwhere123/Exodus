import type {
  ChatAttachment,
  OrchestrationMessageContext,
  ProjectId,
  RunAttemptId,
  RunId,
} from "@exodus/contracts";
import {
  AddRoomMemberPayload,
  type BotId,
  CancelRoomDeliveryPayload,
  ChangeRoomCoordinatorPayload,
  type CommandEnvelope,
  CreateRoomPayload,
  type DeliveryId,
  EXODUS_WS_METHODS,
  type EntityVersion,
  type MessageId,
  RemoveRoomMemberPayload,
  RenameRoomPayload,
  RetryRoomDeliveryPayload,
  type Revision,
  RoomAddMemberCommand,
  RoomCancelDeliveryCommand,
  RoomChangeCoordinatorCommand,
  RoomCreateCommand,
  type RoomId,
  type RoomMention,
  RoomRemoveMemberCommand,
  RoomRenameCommand,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomSetProjectCommand,
  RoomStopMemberRunCommand,
  SendRoomMessagePayload,
  SetRoomProjectPayload,
  StopRoomMemberRunPayload,
} from "@exodus/contracts/exodus";
import * as Schema from "effect/Schema";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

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

export function createRoomDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:rooms",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

export const makeCreateRoomEnvelope = (input: {
  readonly requestId: string;
  readonly name: string;
  readonly coordinatorBotId?: BotId;
  readonly memberBotIds?: ReadonlyArray<BotId>;
  readonly projectId?: ProjectId | null;
}): CommandEnvelope => {
  const decoded = decodeCreateRoomPayload({
    name: input.name,
    ...(input.coordinatorBotId === undefined ? {} : { coordinatorBotId: input.coordinatorBotId }),
    ...(input.memberBotIds === undefined ? {} : { memberBotIds: [...input.memberBotIds] }),
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: null,
    command: RoomCreateCommand,
    payload: encodeCreateRoomPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeRenameRoomEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly name: string;
  readonly expectedRevision: Revision;
  readonly expectedVersion?: Revision | null;
}): CommandEnvelope => {
  const decoded = decodeRenameRoomPayload({
    roomId: input.roomId,
    name: input.name,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion:
      input.expectedVersion === undefined ? decoded.expectedRevision : input.expectedVersion,
    command: RoomRenameCommand,
    payload: encodeRenameRoomPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeAddRoomMemberEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly expectedRevision: Revision;
  readonly expectedVersion?: Revision | null;
}): CommandEnvelope => {
  const decoded = decodeAddRoomMemberPayload({
    roomId: input.roomId,
    botId: input.botId,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion:
      input.expectedVersion === undefined ? decoded.expectedRevision : input.expectedVersion,
    command: RoomAddMemberCommand,
    payload: encodeAddRoomMemberPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeRemoveRoomMemberEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly expectedRevision: Revision;
  readonly successorCoordinatorBotId?: BotId;
  readonly expectedVersion?: Revision | null;
}): CommandEnvelope => {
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
    expectedVersion:
      input.expectedVersion === undefined ? decoded.expectedRevision : input.expectedVersion,
    command: RoomRemoveMemberCommand,
    payload: encodeRemoveRoomMemberPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeChangeRoomCoordinatorEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly coordinatorBotId: BotId;
  readonly expectedRevision: Revision;
  readonly expectedVersion?: Revision | null;
}): CommandEnvelope => {
  const decoded = decodeChangeRoomCoordinatorPayload({
    roomId: input.roomId,
    coordinatorBotId: input.coordinatorBotId,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion:
      input.expectedVersion === undefined ? decoded.expectedRevision : input.expectedVersion,
    command: RoomChangeCoordinatorCommand,
    payload: encodeChangeRoomCoordinatorPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeSetRoomProjectEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly projectId: ProjectId | null;
  readonly expectedRevision: Revision;
  readonly expectedVersion?: Revision | null;
}): CommandEnvelope => {
  const decoded = decodeSetRoomProjectPayload({
    roomId: input.roomId,
    projectId: input.projectId,
    expectedRevision: input.expectedRevision,
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion:
      input.expectedVersion === undefined ? decoded.expectedRevision : input.expectedVersion,
    command: RoomSetProjectCommand,
    payload: encodeSetRoomProjectPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeSendRoomMessageEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly text: string;
  readonly mentions?: ReadonlyArray<RoomMention>;
  readonly replyToMessageId?: MessageId | null;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly composerContext?: OrchestrationMessageContext;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: null,
    command: RoomSendMessageCommand,
    payload: encodeSendRoomMessagePayload({
      roomId: input.roomId,
      text: input.text,
      ...(input.mentions === undefined ? {} : { mentions: [...input.mentions] }),
      ...(input.replyToMessageId === undefined ? {} : { replyToMessageId: input.replyToMessageId }),
      ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
      ...(input.composerContext === undefined ? {} : { composerContext: input.composerContext }),
    }) as CommandEnvelope["payload"],
  });

export const makeRetryRoomDeliveryEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
}): CommandEnvelope => {
  const decoded = decodeRetryRoomDeliveryPayload({
    roomId: input.roomId,
    deliveryId: input.deliveryId,
    ...(input.expectedVersion === undefined || input.expectedVersion === null
      ? {}
      : { expectedVersion: input.expectedVersion }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: RoomRetryDeliveryCommand,
    payload: encodeRetryRoomDeliveryPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeCancelRoomDeliveryEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly deliveryId: DeliveryId;
  readonly expectedVersion?: EntityVersion | null;
}): CommandEnvelope => {
  const decoded = decodeCancelRoomDeliveryPayload({
    roomId: input.roomId,
    deliveryId: input.deliveryId,
    ...(input.expectedVersion === undefined || input.expectedVersion === null
      ? {}
      : { expectedVersion: input.expectedVersion }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: input.expectedVersion ?? null,
    command: RoomCancelDeliveryCommand,
    payload: encodeCancelRoomDeliveryPayload(decoded) as CommandEnvelope["payload"],
  });
};

export const makeStopRoomMemberRunEnvelope = (input: {
  readonly requestId: string;
  readonly roomId: RoomId;
  readonly botId: BotId;
  readonly runId: RunId;
  readonly runAttemptVersion?: RunAttemptId;
  readonly reason?: string;
}): CommandEnvelope => {
  const decoded = decodeStopRoomMemberRunPayload({
    roomId: input.roomId,
    botId: input.botId,
    runId: input.runId,
    ...(input.runAttemptVersion === undefined ? {} : { expectedVersion: input.runAttemptVersion }),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  });
  return makeCommandEnvelope({
    requestId: input.requestId,
    expectedVersion: null,
    command: RoomStopMemberRunCommand,
    payload: encodeStopRoomMemberRunPayload(decoded) as CommandEnvelope["payload"],
  });
};
