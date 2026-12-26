import * as Schema from "effect/Schema";

import {
  CommandId,
  IsoDateTime,
  MessageId as NativeMessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { PiModelSelection } from "../../protocol/identity/domain.ts";
import { ExecutionSnapshotId, SkillId } from "../../execution/binding/execution.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  MessageId,
  Revision,
  RoomId,
  SourceId,
} from "../../protocol/identity/ids.ts";
import {
  FormalSourceStatus,
  SourceAuthor,
  SourceRevisionRef,
} from "../../source/catalog/sources.ts";

export const RoomBotMention = Schema.Struct({
  kind: Schema.Literal("bot"),
  botId: BotId,
  label: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RoomBotMention = typeof RoomBotMention.Type;

export const RoomResourceMention = Schema.Struct({
  kind: Schema.Literal("resource"),
  resourceKind: Schema.Literals(["file", "source", "artifact", "other"]),
  path: Schema.optionalKey(TrimmedNonEmptyString),
  sourceRef: Schema.optionalKey(SourceRevisionRef),
  messageRef: Schema.optionalKey(Schema.Struct({ roomId: RoomId, messageId: MessageId })),
  label: Schema.optionalKey(TrimmedNonEmptyString),
}).check(
  Schema.makeFilter(
    (mention) =>
      mention.path !== undefined ||
      mention.sourceRef !== undefined ||
      mention.messageRef !== undefined ||
      mention.label !== undefined,
    { expected: "at least one resource locator or label on RoomResourceMention" },
  ),
);
export type RoomResourceMention = typeof RoomResourceMention.Type;

export const RoomMention = Schema.Union([RoomBotMention, RoomResourceMention]);
export type RoomMention = typeof RoomMention.Type;

export function extractMentionedBotIds(mentions: ReadonlyArray<RoomMention>): ReadonlyArray<BotId> {
  const seen = new Set<BotId>();
  const botIds: Array<BotId> = [];
  for (const mention of mentions) {
    if (mention.kind === "bot" && !seen.has(mention.botId)) {
      seen.add(mention.botId);
      botIds.push(mention.botId);
    }
  }
  return botIds;
}

export const RoomInvitationSuggestion = Schema.Struct({
  messageId: MessageId,
  recipientBotId: BotId,
  question: TrimmedNonEmptyString,
  allowReply: Schema.Boolean,
});
export type RoomInvitationSuggestion = typeof RoomInvitationSuggestion.Type;

export const RoomInvitationGrant = Schema.Struct({
  botId: BotId,
  remaining: NonNegativeInt,
});
export type RoomInvitationGrant = typeof RoomInvitationGrant.Type;

export const Room = Schema.Struct({
  roomId: RoomId,
  conversationId: ConversationId,
  name: TrimmedNonEmptyString,
  coordinatorBotId: BotId,
  projectId: Schema.NullOr(ProjectId),
  nextSeq: PositiveInt,
  invitationSuggestions: Schema.optionalKey(Schema.Array(RoomInvitationSuggestion)),
  invitationGrants: Schema.optionalKey(Schema.Array(RoomInvitationGrant)),
  revision: Revision,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Room = typeof Room.Type;

export const RoomMemberStatus = Schema.Literals(["active", "removed"]);
export type RoomMemberStatus = typeof RoomMemberStatus.Type;

export const RoomMember = Schema.Union([
  Schema.Struct({
    roomId: RoomId,
    botId: BotId,
    status: Schema.Literal("active"),
    revision: Revision,
    joinedAt: IsoDateTime,
    removedAt: Schema.Null,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({
    roomId: RoomId,
    botId: BotId,
    status: Schema.Literal("removed"),
    revision: Revision,
    joinedAt: IsoDateTime,
    removedAt: IsoDateTime,
    updatedAt: IsoDateTime,
  }),
]);
export type RoomMember = typeof RoomMember.Type;

export const RoomMessagePublicationStatus = Schema.Union([
  Schema.Literal("publishing"),
  FormalSourceStatus,
  Schema.Literal("deleted"),
]);
export type RoomMessagePublicationStatus = typeof RoomMessagePublicationStatus.Type;

export const RoomMessageNativeSource = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  messageId: Schema.NullOr(NativeMessageId),
});
export type RoomMessageNativeSource = typeof RoomMessageNativeSource.Type;

export const RoomMessage = Schema.Struct({
  messageId: MessageId,
  roomId: RoomId,
  seq: PositiveInt,
  author: SourceAuthor,
  sourceId: SourceId,
  revision: Revision,
  publicationStatus: RoomMessagePublicationStatus,
  recordOnly: Schema.optionalKey(Schema.Boolean),
  replyToMessageId: Schema.NullOr(MessageId),
  mentions: Schema.Array(RoomMention),
  bodyText: Schema.String,
  nativeSource: Schema.NullOr(RoomMessageNativeSource),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type RoomMessage = typeof RoomMessage.Type;

export const RecipientDeliveryStatus = Schema.Literals([
  "accepted",
  "dispatching",
  "native_accepted",
  "rejected",
  "unknown",
  "cancelled",
]);
export type RecipientDeliveryStatus = typeof RecipientDeliveryStatus.Type;

export const RecipientDeliveryFrozenInput = Schema.Struct({
  bindingGeneration: PositiveInt,
  modelSelection: PiModelSelection,
  sources: Schema.Array(SourceRevisionRef),
  executionSnapshotId: Schema.optionalKey(Schema.NullOr(ExecutionSnapshotId)),
  allowedSkillIds: Schema.optionalKey(Schema.Array(SkillId)),
});
export type RecipientDeliveryFrozenInput = typeof RecipientDeliveryFrozenInput.Type;

const deliveryFields = {
  deliveryId: DeliveryId,
  roomId: RoomId,
  messageId: MessageId,
  messageRevision: Revision,
  recipientBotId: BotId,
  bindingId: BindingId,
  frozenInput: RecipientDeliveryFrozenInput,
  commandId: CommandId,
  errorCode: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  errorMessage: Schema.optionalKey(Schema.NullOr(Schema.String)),
  retryCount: NonNegativeInt,
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

const DeliveryNativeAcceptance = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
});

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
