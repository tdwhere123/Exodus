import * as Schema from "effect/Schema";

import { ChatAttachment } from "../../content/chatAttachment.ts";
import {
  IsoDateTime,
  MessageId as NativeMessageId,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../identity/baseSchemas.ts";
import { OrchestrationV2HeldQueueDisposition } from "../../orchestration/v2/v2ThreadRecords.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../commands/primitives.ts";
import { ExecutionBindingProjection, PiModelSelection } from "../domain.ts";
import { ExecutionSnapshotId, ExplicitPiModelSelection, SkillId, ToolId } from "../execution.ts";
import { AnchorId, BindingId, BotId, ConversationId, EntityVersion, SourceId } from "../ids.ts";
import { CompactionId, HandoffId } from "../segments/segments.ts";
import { SourceRevisionRef } from "../sources.ts";

export const ForkCreateNativeCommand = "fork.createNative";
export const ForkCreateSummaryContinuationCommand = "fork.createSummaryContinuation";
export const ForkUpdateModelOverrideCommand = "fork.updateModelOverride";
export const ForkSendMessageCommand = "fork.sendMessage";
export const ForkBringBackConclusionCommand = "fork.bringBackConclusion";

export const ForkUserCommands = [
  ForkCreateNativeCommand,
  ForkCreateSummaryContinuationCommand,
  ForkUpdateModelOverrideCommand,
  ForkSendMessageCommand,
  ForkBringBackConclusionCommand,
] as const;

export const ForkMode = Schema.Literals(["native_fork", "summary_continuation"]);
export type ForkMode = typeof ForkMode.Type;

export const ForkStatus = Schema.Literals(["pending_native_fork", "active", "failed", "archived"]);
export type ForkStatus = typeof ForkStatus.Type;

export const ForkProjection = Schema.Struct({
  forkConversationId: ConversationId,
  botId: BotId,
  originConversationId: ConversationId,
  originBindingId: BindingId,
  originThreadId: ThreadId,
  originCutRunId: Schema.NullOr(RunId),
  originTurnItemId: Schema.NullOr(TurnItemId),
  originDisplayOrder: Schema.NullOr(NonNegativeInt),
  mode: ForkMode,
  projectId: Schema.NullOr(ProjectId),
  bindingId: BindingId,
  threadId: ThreadId,
  modelOverride: Schema.NullOr(PiModelSelection),
  handoffId: Schema.NullOr(HandoffId),
  title: TrimmedNonEmptyString,
  status: ForkStatus,
  failureReason: Schema.NullOr(Schema.String),
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ForkProjection = typeof ForkProjection.Type;

export const ForkAnchorL1 = Schema.Struct({
  anchorId: AnchorId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  turnItemId: Schema.NullOr(TurnItemId),
  kind: Schema.Literal("fork_cut_point"),
  title: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  displayOrder: NonNegativeInt,
  anchoredAt: IsoDateTime,
  forkConversationId: ConversationId,
  forkBindingId: BindingId,
  forkThreadId: ThreadId,
  botId: BotId,
  forkProjectId: Schema.NullOr(ProjectId),
  originCutRunId: Schema.NullOr(RunId),
  mode: ForkMode,
  status: ForkStatus,
});
export type ForkAnchorL1 = typeof ForkAnchorL1.Type;

export const ForkBringBackRecord = Schema.Struct({
  bringBackId: TrimmedNonEmptyString,
  forkConversationId: ConversationId,
  targetConversationId: ConversationId,
  targetBindingId: BindingId,
  citedSource: SourceRevisionRef,
  summaryText: TrimmedNonEmptyString,
  createdSourceId: SourceId,
  createdAt: IsoDateTime,
});
export type ForkBringBackRecord = typeof ForkBringBackRecord.Type;

export const ForkCreateNativePayload = strictCommandStruct({
  originConversationId: ConversationId,
  originBindingId: BindingId,
  originCutRunId: RunId,
  targetProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  modelOverride: Schema.optionalKey(Schema.NullOr(PiModelSelection)),
});
export type ForkCreateNativePayload = typeof ForkCreateNativePayload.Type;

export const ForkCreateSummaryContinuationPayload = strictCommandStruct({
  originConversationId: ConversationId,
  originBindingId: BindingId,
  targetProjectId: Schema.NullOr(ProjectId),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  modelOverride: Schema.optionalKey(Schema.NullOr(PiModelSelection)),
  explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  confirmedCompactionId: Schema.optionalKey(Schema.NullOr(CompactionId)),
});
export type ForkCreateSummaryContinuationPayload = typeof ForkCreateSummaryContinuationPayload.Type;

export const ForkUpdateModelOverridePayload = strictCommandStruct({
  forkConversationId: ConversationId,
  modelOverride: Schema.NullOr(PiModelSelection),
  expectedVersion: EntityVersion,
});
export type ForkUpdateModelOverridePayload = typeof ForkUpdateModelOverridePayload.Type;

export const ForkSendMessagePayload = strictCommandStruct({
  forkConversationId: ConversationId,
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(ChatAttachment)),
  explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  heldQueueDisposition: Schema.optionalKey(OrchestrationV2HeldQueueDisposition),
});
export type ForkSendMessagePayload = typeof ForkSendMessagePayload.Type;

export const ForkBringBackConclusionPayload = strictCommandStruct({
  forkConversationId: ConversationId,
  citedSource: SourceRevisionRef,
  note: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ForkBringBackConclusionPayload = typeof ForkBringBackConclusionPayload.Type;

export const RoomForkNotSupportedError = Schema.Struct({
  kind: Schema.Literal("room_fork_not_supported"),
  conversationId: ConversationId,
  message: TrimmedNonEmptyString,
});
export type RoomForkNotSupportedError = typeof RoomForkNotSupportedError.Type;

export const CrossProjectForkGuidance = Schema.Struct({
  kind: Schema.Literal("cross_project_requires_summary_continuation"),
  originConversationId: ConversationId,
  originBindingId: BindingId,
  originProjectId: Schema.NullOr(ProjectId),
  targetProjectId: Schema.NullOr(ProjectId),
  suggestedCommand: Schema.Literal(ForkCreateSummaryContinuationCommand),
  message: TrimmedNonEmptyString,
});
export type CrossProjectForkGuidance = typeof CrossProjectForkGuidance.Type;

export const ForkProjectGrantRequired = Schema.Struct({
  kind: Schema.Literal("project_grant_required"),
  botId: BotId,
  projectId: ProjectId,
  message: TrimmedNonEmptyString,
});
export type ForkProjectGrantRequired = typeof ForkProjectGrantRequired.Type;

export const ForkCreateSuccess = Schema.Struct({
  kind: Schema.Literal("created"),
  fork: ForkProjection,
  binding: ExecutionBindingProjection,
  handoffId: Schema.NullOr(HandoffId),
  droppedMixedSummary: Schema.Boolean,
  summaryDroppedReason: Schema.NullOr(TrimmedNonEmptyString),
});
export type ForkCreateSuccess = typeof ForkCreateSuccess.Type;

export const ForkCreateResult = Schema.Union([
  ForkCreateSuccess,
  RoomForkNotSupportedError,
  CrossProjectForkGuidance,
  ForkProjectGrantRequired,
]);
export type ForkCreateResult = typeof ForkCreateResult.Type;

export const ForkUpdateModelOverrideResult = Schema.Struct({
  kind: Schema.Literal("updated"),
  fork: ForkProjection,
});
export type ForkUpdateModelOverrideResult = typeof ForkUpdateModelOverrideResult.Type;

export const ForkSendMessageSuccess = Schema.Struct({
  kind: Schema.Literal("accepted"),
  forkConversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  messageId: NativeMessageId,
  snapshotId: ExecutionSnapshotId,
  modelSelection: ExplicitPiModelSelection,
  allowedSkillIds: Schema.Array(SkillId),
  allowedToolIds: Schema.Array(ToolId),
  handoffId: Schema.NullOr(HandoffId),
});
export type ForkSendMessageSuccess = typeof ForkSendMessageSuccess.Type;

export const ForkSendMessageResult = Schema.Union([
  ForkSendMessageSuccess,
  ForkProjectGrantRequired,
]);
export type ForkSendMessageResult = typeof ForkSendMessageResult.Type;

export const ForkBringBackConclusionResult = Schema.Struct({
  kind: Schema.Literal("brought_back"),
  record: ForkBringBackRecord,
  zeroWake: Schema.Literal(true),
});
export type ForkBringBackConclusionResult = typeof ForkBringBackConclusionResult.Type;

export const ForkCommandDescriptors = {
  [ForkCreateNativeCommand]: defineCommandDescriptor({
    command: ForkCreateNativeCommand,
    precondition: {},
    payload: ForkCreateNativePayload,
    result: ForkCreateResult,
  }),
  [ForkCreateSummaryContinuationCommand]: defineCommandDescriptor({
    command: ForkCreateSummaryContinuationCommand,
    precondition: {},
    payload: ForkCreateSummaryContinuationPayload,
    result: ForkCreateResult,
  }),
  [ForkUpdateModelOverrideCommand]: defineCommandDescriptor({
    command: ForkUpdateModelOverrideCommand,
    precondition: {},
    payload: ForkUpdateModelOverridePayload,
    result: ForkUpdateModelOverrideResult,
  }),
  [ForkSendMessageCommand]: defineCommandDescriptor({
    command: ForkSendMessageCommand,
    precondition: {},
    payload: ForkSendMessagePayload,
    result: ForkSendMessageResult,
  }),
  [ForkBringBackConclusionCommand]: defineCommandDescriptor({
    command: ForkBringBackConclusionCommand,
    precondition: {},
    payload: ForkBringBackConclusionPayload,
    result: ForkBringBackConclusionResult,
  }),
} as const;

export const ForkCommand = Schema.Union([
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkCreateNativeCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkCreateSummaryContinuationCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkUpdateModelOverrideCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkSendMessageCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkBringBackConclusionCommand]),
]);
export type ForkCommand = typeof ForkCommand.Type;
