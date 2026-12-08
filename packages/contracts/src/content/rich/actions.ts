import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  InternalFault,
  makeCommandEnvelopeSchema,
} from "../../protocol/command/primitives.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  RoomId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";
import { RichUiComponent, RichUiPersistedComponent } from "./componentSpecs.ts";
import {
  RICH_UI_CHECKLIST_MAX_OPTIONS,
  RICH_UI_FORM_MAX_FIELDS,
  RichActionId,
  RichArtifactPreviewMode,
  RichComponentId,
  RichViewActionCommand,
  RichViewId,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
  SafeRichComponentId,
  SafeRichNonEmptyText,
  SafeRichString,
  strictRichStruct,
} from "./schemas.ts";

export {
  RichViewActionCommand,
  RichViewInvalidActionReason,
  RichViewInvalidationReason,
  RichViewPermissionDenyReason,
};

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
  title: Schema.NullOr(SafeRichNonEmptyText(160)),
  components: Schema.Array(RichUiPersistedComponent),
  referencedSources: Schema.Array(SourceRevisionRef),
  status: RichViewStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type RichViewRecord = typeof RichViewRecord.Type;

export const RichReplayedView = Schema.Struct({
  ...RichViewRecord.fields,
  components: Schema.Array(RichUiComponent),
});
export type RichReplayedView = typeof RichReplayedView.Type;

export const RichLocalActionKind = Schema.Literals([
  "sort",
  "filter",
  "collapse",
  "zoom",
  "open_artifact_preview",
]);
export type RichLocalActionKind = typeof RichLocalActionKind.Type;

export const RichServerActionKind = Schema.Literals([
  "choice_submit",
  "form_submit",
  "continue_with_selection",
]);
export type RichServerActionKind = typeof RichServerActionKind.Type;

export const RichViewLocalActionEnvelope = Schema.Union([
  strictRichStruct({
    channel: Schema.Literal("local"),
    actionKind: Schema.Literal("sort"),
    viewId: RichViewId,
    componentId: SafeRichComponentId,
    columnKey: SafeRichNonEmptyText(64),
    direction: Schema.Literals(["asc", "desc", "none"]),
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    actionKind: Schema.Literal("filter"),
    viewId: RichViewId,
    componentId: SafeRichComponentId,
    query: SafeRichString(256),
    columnKey: Schema.optionalKey(SafeRichNonEmptyText(64)),
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    actionKind: Schema.Literal("collapse"),
    viewId: RichViewId,
    componentId: SafeRichComponentId,
    collapsed: Schema.Boolean,
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    actionKind: Schema.Literal("zoom"),
    viewId: RichViewId,
    componentId: SafeRichComponentId,
    zoomLevel: Schema.Finite.check(Schema.isBetween({ minimum: 0.25, maximum: 4 })),
  }),
  strictRichStruct({
    channel: Schema.Literal("local"),
    actionKind: Schema.Literal("open_artifact_preview"),
    viewId: RichViewId,
    componentId: SafeRichComponentId,
    sourceRef: SourceRevisionRef,
    previewMode: RichArtifactPreviewMode,
  }),
]);
export type RichViewLocalActionEnvelope = typeof RichViewLocalActionEnvelope.Type;

export const RichChoiceSubmitPayload = strictRichStruct({
  selectedOptionIds: Schema.Array(SafeRichNonEmptyText(64)).check(
    Schema.isMaxLength(RICH_UI_CHECKLIST_MAX_OPTIONS),
  ),
});
export type RichChoiceSubmitPayload = typeof RichChoiceSubmitPayload.Type;

export const RichContinueSelectionPayload = strictRichStruct({
  selectedOptionIds: Schema.Array(SafeRichNonEmptyText(64)).check(
    Schema.isMaxLength(RICH_UI_CHECKLIST_MAX_OPTIONS),
  ),
  note: Schema.optionalKey(SafeRichString(1_000)),
});
export type RichContinueSelectionPayload = typeof RichContinueSelectionPayload.Type;

export const RichFormFieldValue = Schema.Union([
  SafeRichString(4_000),
  Schema.Finite,
  Schema.Boolean,
  Schema.Null,
]);
export type RichFormFieldValue = typeof RichFormFieldValue.Type;

export const RichFormSubmitPayload = strictRichStruct({
  values: Schema.Record(SafeRichNonEmptyText(64), RichFormFieldValue),
}).check(
  Schema.makeFilter((payload) => Object.keys(payload.values).length <= RICH_UI_FORM_MAX_FIELDS, {
    expected: "at most 24 submitted form field values",
  }),
);
export type RichFormSubmitPayload = typeof RichFormSubmitPayload.Type;

export const RichViewServerActionEnvelope = Schema.Union([
  strictRichStruct({
    channel: Schema.Literal("server"),
    actionId: RichActionId,
    viewId: RichViewId,
    sourceVersion: EntityVersion,
    componentId: SafeRichComponentId,
    actionKind: Schema.Literal("choice_submit"),
    payload: RichChoiceSubmitPayload,
  }),
  strictRichStruct({
    channel: Schema.Literal("server"),
    actionId: RichActionId,
    viewId: RichViewId,
    sourceVersion: EntityVersion,
    componentId: SafeRichComponentId,
    actionKind: Schema.Literal("continue_with_selection"),
    payload: RichContinueSelectionPayload,
  }),
  strictRichStruct({
    channel: Schema.Literal("server"),
    actionId: RichActionId,
    viewId: RichViewId,
    sourceVersion: EntityVersion,
    componentId: SafeRichComponentId,
    actionKind: Schema.Literal("form_submit"),
    payload: RichFormSubmitPayload,
  }),
]);
export type RichViewServerActionEnvelope = typeof RichViewServerActionEnvelope.Type;

export const RichViewActionEnvelope = Schema.Union([
  RichViewLocalActionEnvelope,
  RichViewServerActionEnvelope,
]);
export type RichViewActionEnvelope = typeof RichViewActionEnvelope.Type;

export const RichActionContinuation = strictRichStruct({
  kind: Schema.Literal("user_turn_input"),
  viewId: RichViewId,
  componentId: SafeRichComponentId,
  selectedOptionIds: Schema.Array(SafeRichNonEmptyText(64)),
  selectedLabels: Schema.Array(SafeRichNonEmptyText(160)),
  summaryText: SafeRichNonEmptyText(2_000),
});
export type RichActionContinuation = typeof RichActionContinuation.Type;

export const RichViewActionReceipt = strictRichStruct({
  actionId: RichActionId,
  viewId: RichViewId,
  componentId: SafeRichComponentId,
  actionKind: RichServerActionKind,
  sourceVersion: EntityVersion,
  status: Schema.Literal("committed"),
  acceptedAt: IsoDateTime,
  continuation: Schema.NullOr(RichActionContinuation),
  // "sent" means canonical message admission, not the model's reply.
  continuationDispatch: Schema.optionalKey(
    Schema.Literals(["queued", "sent", "failed", "not_sent"]),
  ),
  // Saved choices are durable without being a request to start a model turn.
  submittedSelection: Schema.optionalKey(RichChoiceSubmitPayload.fields.selectedOptionIds),
  // Displayable answers copied from the durable request payload. Absent means
  // those answers are not available to show; an empty record means none of the
  // submitted fields may be displayed. Neither case is the form's defaults.
  submittedValues: Schema.optionalKey(Schema.Record(SafeRichNonEmptyText(64), RichFormFieldValue)),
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
  excerptComponentId: Schema.optionalKey(RichComponentId),
});
export type RichContentReplayRequest = typeof RichContentReplayRequest.Type;

export const RichContentReplayResponse = RichViewReplayResult;
export type RichContentReplayResponse = typeof RichContentReplayResponse.Type;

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
      "components_not_array",
      "empty_components",
      "too_many_components",
      "view_size_exceeded",
      "invalid_title",
      "no_renderable_component",
    ]),
  }),
  InternalFault,
]);
export type RichViewCreateError = typeof RichViewCreateError.Type;
