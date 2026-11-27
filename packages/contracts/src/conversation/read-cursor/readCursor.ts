import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId as NativeMessageId,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import {
  BindingId,
  ConversationId,
  MessageId as RoomMessageId,
  Revision,
  RoomId,
} from "../../protocol/identity/ids.ts";

export const ConversationKind = Schema.Literals(["main", "room", "fork"]);
export type ConversationKind = typeof ConversationKind.Type;

export const ConversationTimelineReadAnchor = Schema.Struct({
  kind: Schema.Literal("timeline_item"),
  bindingId: BindingId,
  turnItemId: TurnItemId,
  messageId: Schema.optionalKey(Schema.NullOr(NativeMessageId)),
});
export type ConversationTimelineReadAnchor = typeof ConversationTimelineReadAnchor.Type;

export const ConversationRoomReadAnchor = Schema.Struct({
  kind: Schema.Literal("room_seq"),
  roomId: RoomId,
  seq: PositiveInt,
  messageId: Schema.optionalKey(Schema.NullOr(RoomMessageId)),
});
export type ConversationRoomReadAnchor = typeof ConversationRoomReadAnchor.Type;

export const ConversationReadAnchor = Schema.Union([
  ConversationTimelineReadAnchor,
  ConversationRoomReadAnchor,
]);
export type ConversationReadAnchor = typeof ConversationReadAnchor.Type;

export const ConversationReadState = Schema.Struct({
  conversationId: ConversationId,
  conversationKind: ConversationKind,
  cursor: Schema.NullOr(ConversationReadAnchor),
  unreadCount: NonNegativeInt,
  firstUnreadAnchor: Schema.NullOr(ConversationReadAnchor),
  /** Diagnostic label of the client/session that last moved the cursor; never alters read logic. */
  lastDeviceSource: Schema.NullOr(TrimmedNonEmptyString),
  version: Revision,
  markedAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type ConversationReadState = typeof ConversationReadState.Type;

export const ConversationMarkReadCommand = "conversation.markRead";
export const ConversationMarkAllReadCommand = "conversation.markAllRead";

export const ConversationReadCursorUserCommands = [
  ConversationMarkReadCommand,
  ConversationMarkAllReadCommand,
] as const;

export const ConversationMarkReadPayload = strictCommandStruct({
  conversationId: ConversationId,
  anchor: ConversationReadAnchor,
  deviceSource: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ConversationMarkReadPayload = typeof ConversationMarkReadPayload.Type;

export const ConversationMarkReadResult = Schema.Struct({
  readState: ConversationReadState,
  advanced: Schema.Boolean,
});
export type ConversationMarkReadResult = typeof ConversationMarkReadResult.Type;

export const ConversationMarkAllReadPayload = strictCommandStruct({
  conversationId: Schema.optionalKey(Schema.NullOr(ConversationId)),
  deviceSource: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ConversationMarkAllReadPayload = typeof ConversationMarkAllReadPayload.Type;

export const ConversationMarkAllReadResult = Schema.Struct({
  updatedStates: Schema.Array(ConversationReadState),
  advancedCount: NonNegativeInt,
});
export type ConversationMarkAllReadResult = typeof ConversationMarkAllReadResult.Type;

export const ConversationReadCursorErrorReason = Schema.Literals([
  "conversation_not_found",
  "invalid_anchor",
  "anchor_not_finalized",
  "anchor_kind_mismatch",
]);
export type ConversationReadCursorErrorReason = typeof ConversationReadCursorErrorReason.Type;

export const ConversationReadCursorInvalidDetail = Schema.TaggedStruct(
  "conversation_read_cursor_invalid",
  {
    conversationId: ConversationId,
    reason: ConversationReadCursorErrorReason,
  },
);
export type ConversationReadCursorInvalidDetail = typeof ConversationReadCursorInvalidDetail.Type;

export const ConversationReadCursorError = Schema.Union([
  Schema.TaggedStruct("conversation_not_found", {
    conversationId: ConversationId,
  }),
  Schema.TaggedStruct("invalid_anchor", {
    conversationId: ConversationId,
  }),
  Schema.TaggedStruct("anchor_not_finalized", {
    conversationId: ConversationId,
  }),
  Schema.TaggedStruct("anchor_kind_mismatch", {
    conversationId: ConversationId,
    expectedKind: ConversationKind,
    actualAnchorKind: Schema.Literals(["timeline_item", "room_seq"]),
  }),
]);
export type ConversationReadCursorError = typeof ConversationReadCursorError.Type;

export const ConversationReadCursorCommandDescriptors = {
  [ConversationMarkReadCommand]: defineCommandDescriptor({
    command: ConversationMarkReadCommand,
    precondition: {},
    payload: ConversationMarkReadPayload,
    result: ConversationMarkReadResult,
  }),
  [ConversationMarkAllReadCommand]: defineCommandDescriptor({
    command: ConversationMarkAllReadCommand,
    precondition: {},
    payload: ConversationMarkAllReadPayload,
    result: ConversationMarkAllReadResult,
  }),
} as const;

export const ConversationReadCursorCommand = Schema.Union([
  makeCommandEnvelopeSchema(ConversationReadCursorCommandDescriptors[ConversationMarkReadCommand]),
  makeCommandEnvelopeSchema(
    ConversationReadCursorCommandDescriptors[ConversationMarkAllReadCommand],
  ),
]);
export type ConversationReadCursorCommand = typeof ConversationReadCursorCommand.Type;
