import * as Schema from "effect/Schema";

import {
  CommandId,
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import { PiModelSelection } from "./domain.ts";
import { BindingId, BotId, DeliveryId, MessageId, Revision, RoomId } from "./ids.ts";
import { FormalSourceStatus, SourceAuthor, SourceRevisionRef } from "./sources.ts";

export const Room = Schema.Struct({
  roomId: RoomId,
  name: TrimmedNonEmptyString,
  coordinatorBotId: BotId,
  projectId: Schema.NullOr(ProjectId),
  revision: Revision,
});
export type Room = typeof Room.Type;

export const RoomMember = Schema.Struct({
  roomId: RoomId,
  botId: BotId,
  status: Schema.Literals(["active", "removed"]),
  revision: Revision,
});
export type RoomMember = typeof RoomMember.Type;

export const RoomMessage = Schema.Struct({
  messageId: MessageId,
  roomId: RoomId,
  seq: PositiveInt,
  author: SourceAuthor,
  revision: Revision,
  publicationStatus: Schema.Union([Schema.Literal("publishing"), FormalSourceStatus]),
  nativeSource: Schema.NullOr(
    Schema.Struct({ threadId: ThreadId, runId: Schema.NullOr(RunId), messageId: NativeMessageId }),
  ),
});
export type RoomMessage = typeof RoomMessage.Type;

const deliveryFields = {
  deliveryId: DeliveryId,
  messageId: MessageId,
  messageRevision: Revision,
  bindingId: BindingId,
  frozenInput: Schema.Struct({
    bindingGeneration: PositiveInt,
    modelSelection: PiModelSelection,
    sources: Schema.Array(SourceRevisionRef),
  }),
  commandId: CommandId,
};

const DeliveryNativeAcceptance = Schema.Struct({ threadId: ThreadId, runId: Schema.NullOr(RunId) });

export const RecipientDelivery = Schema.Union([
  Schema.Struct({
    ...deliveryFields,
    status: Schema.Literal("native_accepted"),
    nativeAcceptance: DeliveryNativeAcceptance,
  }),
  Schema.Struct({
    ...deliveryFields,
    status: Schema.Literal("cancelled"),
    nativeAcceptance: Schema.NullOr(DeliveryNativeAcceptance),
  }),
  Schema.Struct({
    ...deliveryFields,
    status: Schema.Literals(["accepted", "dispatching", "rejected", "unknown"]),
    nativeAcceptance: Schema.Null,
  }),
]);
export type RecipientDelivery = typeof RecipientDelivery.Type;
