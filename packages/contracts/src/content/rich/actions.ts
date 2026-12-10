import * as Schema from "effect/Schema";

import {
  defineCommandDescriptor,
  InternalFault,
  makeCommandEnvelopeSchema,
} from "../../protocol/command/primitives.ts";
import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  RoomId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";
import {
  RichActionId,
  RichComponentId,
  RichViewActionCommand,
  RichViewId,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
} from "./identifiers.ts";
import {
  RichArtifactPreviewMode,
  RichPrimitiveStateMap,
  RichPrimitiveStateValue,
  RichUiNode,
  RichUiPersistedNode,
} from "./primitives.ts";

export {
  RichViewActionCommand,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
};

const strictRichStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

export const RichViewAuthor = Schema.Union([
  strictRichStruct({
    kind: Schema.Literal("bot"),
    botId: BotId,
    originBindingId: BindingId,
  }),
  strictRichStruct({
    kind: Schema.Literal("system"),
    originBindingId: Schema.NullOr(BindingId),
  }),
]);
export type RichViewAuthor = typeof RichViewAuthor.Type;

export const RichViewStatus = Schema.Literals(["active", "invalidated", "deleted"]);
export type RichViewStatus = typeof RichViewStatus.Type;

export const RichViewRecord = Schema.Struct({
  viewId: RichViewId,
  author: RichViewAuthor,
  conversationId: ConversationId,
  roomId: Schema.NullOr(RoomId),
  workItemId: Schema.NullOr(WorkItemId),
  projectId: Schema.NullOr(ProjectId),
  sourceVersion: EntityVersion,
  title: Schema.NullOr(TrimmedNonEmptyString),
  state: RichPrimitiveStateMap,
  nodes: Schema.Array(RichUiPersistedNode),
  referencedSources: Schema.Array(SourceRevisionRef),
  savedName: Schema.NullOr(TrimmedNonEmptyString),
  pinned: Schema.Boolean,
  reusable: Schema.Boolean,
  savedAt: Schema.NullOr(IsoDateTime),
  status: RichViewStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type RichViewRecord = typeof RichViewRecord.Type;

export const RichReplayedView = Schema.Struct({
  ...RichViewRecord.fields,
  nodes: Schema.Array(RichUiNode),
});
export type RichReplayedView = typeof RichReplayedView.Type;

export const RichLocalActionKind = Schema.Literals([
  "@Set",
  "@Toggle",
  "@Reset",
  "@OpenArtifact",
  "@JumpSource",
]);
export type RichLocalActionKind = typeof RichLocalActionKind.Type;

export const RichServerActionKind = Schema.Literals(["submit", "continue"]);
export type RichServerActionKind = typeof RichServerActionKind.Type;

export const RichViewServerActionPayload = strictRichStruct({
  values: RichPrimitiveStateMap,
  include: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  summary: Schema.optionalKey(Schema.String),
});
export type RichViewServerActionPayload = typeof RichViewServerActionPayload.Type;

export const RichViewLocalActionEnvelope = Schema.Union([
  strictRichStruct({
    channel: Schema.Literal("local"),
    viewId: RichViewId,
    componentId: RichComponentId,
    actionKind: Schema.Literal("@Set"),
    key: TrimmedNonEmptyString,
    value: RichPrimitiveStateValue,
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    viewId: RichViewId,
    componentId: RichComponentId,
    actionKind: Schema.Literal("@Toggle"),
    key: TrimmedNonEmptyString,
    item: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    viewId: RichViewId,
    componentId: RichComponentId,
    actionKind: Schema.Literal("@Reset"),
    key: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    viewId: RichViewId,
    componentId: RichComponentId,
    actionKind: Schema.Literal("@OpenArtifact"),
    sourceRef: SourceRevisionRef,
    previewMode: Schema.optionalKey(RichArtifactPreviewMode),
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    viewId: RichViewId,
    componentId: RichComponentId,
    actionKind: Schema.Literal("@JumpSource"),
    sourceRef: SourceRevisionRef,
  }),
]);
export type RichViewLocalActionEnvelope = typeof RichViewLocalActionEnvelope.Type;

export const RichViewServerActionEnvelope = strictRichStruct({
  channel: Schema.Literal("server"),
  actionId: RichActionId,
  viewId: RichViewId,
  sourceVersion: EntityVersion,
  componentId: RichComponentId,
  actionKind: RichServerActionKind,
  payload: RichViewServerActionPayload,
  conversationId: Schema.optionalKey(ConversationId),
});
export type RichViewServerActionEnvelope = typeof RichViewServerActionEnvelope.Type;

export const RichViewActionEnvelope = Schema.Union([
  RichViewLocalActionEnvelope,
  RichViewServerActionEnvelope,
]);
export type RichViewActionEnvelope = typeof RichViewActionEnvelope.Type;

export const RichActionContinuation = strictRichStruct({
  kind: Schema.Literal("user_turn_input"),
  viewId: RichViewId,
  componentId: RichComponentId,
  summaryText: TrimmedNonEmptyString,
  submittedValues: Schema.optionalKey(RichPrimitiveStateMap),
});
export type RichActionContinuation = typeof RichActionContinuation.Type;

export const RichViewActionReceipt = strictRichStruct({
  actionId: RichActionId,
  viewId: RichViewId,
  componentId: RichComponentId,
  actionKind: RichServerActionKind,
  sourceVersion: EntityVersion,
  status: Schema.Literal("committed"),
  acceptedAt: IsoDateTime,
  continuation: Schema.NullOr(RichActionContinuation),
  // "sent" means canonical message admission, not the model's reply.
  continuationDispatch: Schema.optionalKey(
    Schema.Literals(["queued", "sent", "failed", "not_sent"]),
  ),
  submittedValues: Schema.optionalKey(RichPrimitiveStateMap),
});
export type RichViewActionReceipt = typeof RichViewActionReceipt.Type;

/** The durable request written only after a Rich View action has been accepted. */
export const RichContinuationRequest = Schema.Struct({
  type: Schema.Literal("exodus.rich.continue"),
  actionId: RichActionId,
  viewId: RichViewId,
  sourceVersion: EntityVersion,
  bindingId: BindingId,
  bindingGeneration: Schema.Int,
  text: Schema.String,
});
export type RichContinuationRequest = typeof RichContinuationRequest.Type;

export const RichViewActionCommandPayload = strictRichStruct({
  envelope: RichViewServerActionEnvelope,
});
export type RichViewActionCommandPayload = typeof RichViewActionCommandPayload.Type;

export const RichContentCommandDescriptors = {
  [RichViewActionCommand]: defineCommandDescriptor({
    command: RichViewActionCommand,
    precondition: {},
    payload: RichViewActionCommandPayload,
    result: RichViewActionReceipt,
  }),
} as const;

export const RichContentCommand = Schema.Union([
  makeCommandEnvelopeSchema(RichContentCommandDescriptors[RichViewActionCommand]),
]);
export type RichContentCommand = typeof RichContentCommand.Type;

export const RichViewReplayResult = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ready"),
    view: RichReplayedView,
    excerptTarget: Schema.optionalKey(
      Schema.Union([
        Schema.Struct({
          conversationId: ConversationId,
          bindingId: BindingId,
          turnItemId: TurnItemId,
          messageId: TrimmedNonEmptyString,
        }),
        Schema.Struct({
          conversationId: ConversationId,
          roomSeq: PositiveInt,
          messageId: TrimmedNonEmptyString,
        }),
      ]),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("invalidated"),
    viewId: RichViewId,
    reason: RichViewInvalidationReason,
  }),
  Schema.Struct({
    kind: Schema.Literal("not_found"),
    viewId: RichViewId,
  }),
]);
export type RichViewReplayResult = typeof RichViewReplayResult.Type;

export const RichContentListRequest = strictRichStruct({
  conversationId: ConversationId,
});
export type RichContentListRequest = typeof RichContentListRequest.Type;

export const RichContentListResponse = Schema.Struct({
  views: Schema.Array(RichReplayedView),
  actionReceipts: Schema.Array(RichViewActionReceipt),
});
export type RichContentListResponse = typeof RichContentListResponse.Type;

export const RichContentReplayRequest = strictRichStruct({
  viewId: RichViewId,
  conversationId: Schema.optionalKey(ConversationId),
  excerptComponentId: Schema.optionalKey(RichComponentId),
});
export type RichContentReplayRequest = typeof RichContentReplayRequest.Type;

export const RichContentReplayResponse = RichViewReplayResult;
export type RichContentReplayResponse = typeof RichContentReplayResponse.Type;

export const RichSavedViewsScope = Schema.Literals(["conversation", "reusable", "all"]);
export type RichSavedViewsScope = typeof RichSavedViewsScope.Type;

export const RichContentListSavedRequest = strictRichStruct({
  conversationId: Schema.optionalKey(ConversationId),
  scope: Schema.optionalKey(RichSavedViewsScope),
  pinnedOnly: Schema.optionalKey(Schema.Boolean),
});
export type RichContentListSavedRequest = typeof RichContentListSavedRequest.Type;

export const RichContentSaveRequest = strictRichStruct({
  viewId: RichViewId,
  savedName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pinned: Schema.optionalKey(Schema.Boolean),
  reusable: Schema.optionalKey(Schema.Boolean),
  conversationId: Schema.optionalKey(ConversationId),
});
export type RichContentSaveRequest = typeof RichContentSaveRequest.Type;

export const RichContentSaveResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("saved"),
    view: RichReplayedView,
  }),
  Schema.Struct({
    kind: Schema.Literal("rejected"),
    viewId: RichViewId,
    reason: TrimmedNonEmptyString,
  }),
]);
export type RichContentSaveResponse = typeof RichContentSaveResponse.Type;

export const RichContentReuseRequest = strictRichStruct({
  sourceViewId: RichViewId,
  conversationId: ConversationId,
  savedName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pinned: Schema.optionalKey(Schema.Boolean),
});
export type RichContentReuseRequest = typeof RichContentReuseRequest.Type;

export const RichViewActionError = Schema.Union([
  Schema.TaggedStruct("view_invalidated", {
    viewId: RichViewId,
    reason: RichViewInvalidationReason,
  }),
  Schema.TaggedStruct("permission_denied", {
    viewId: RichViewId,
    reason: RichViewPermissionDenyReason,
  }),
  Schema.TaggedStruct("version_conflict", {
    viewId: RichViewId,
    expectedVersion: EntityVersion,
    actualVersion: EntityVersion,
  }),
  Schema.TaggedStruct("duplicate_action", {
    actionId: RichActionId,
    viewId: RichViewId,
  }),
  Schema.TaggedStruct("action_payload_conflict", {
    actionId: RichActionId,
    viewId: RichViewId,
  }),
  Schema.TaggedStruct("invalid_action", {
    viewId: RichViewId,
    componentId: RichComponentId,
    reason: RichViewInvalidActionReason,
  }),
  InternalFault,
]);
export type RichViewActionError = typeof RichViewActionError.Type;

export const RichViewCreateError = Schema.Union([
  Schema.TaggedStruct("invalid_view", {
    reason: Schema.Literals([
      "nodes_not_array",
      "empty_nodes",
      "too_many_nodes",
      "depth_exceeded",
      "view_size_exceeded",
      "invalid_title",
      "invalid_state",
      "invalid_saved_name",
      "no_renderable_component",
    ]),
  }),
  InternalFault,
]);
export type RichViewCreateError = typeof RichViewCreateError.Type;
