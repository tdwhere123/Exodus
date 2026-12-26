import * as Schema from "effect/Schema";

import { ChatAttachment } from "../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/attachment/composerContext.ts";
import {
  IsoDateTime,
  MessageId as NativeMessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import { ExecutionHeldQueueDisposition } from "../../execution/records/threads.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { ExecutionBindingProjection, PiModelSelection } from "../../protocol/identity/domain.ts";
import {
  ExecutionSnapshotId,
  ExplicitPiModelSelection,
  SkillId,
  ToolId,
} from "../../execution/binding/execution.ts";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  SourceId,
} from "../../protocol/identity/ids.ts";
import { CompactionId, HandoffId } from "../segment/segments.ts";
import { SourcePageCursor, SourceRevisionRef } from "../../source/catalog/sources.ts";
import { ForkRemoteFocus } from "../../work/item/placement.ts";

export const ForkCreateNativeCommand = "fork.createNative";
export const ForkCreateSummaryContinuationCommand = "fork.createSummaryContinuation";
export const ForkUpdateModelOverrideCommand = "fork.updateModelOverride";
export const ForkSendMessageCommand = "fork.sendMessage";
export const ForkBringBackConclusionCommand = "fork.bringBackConclusion";

export const ForkConclusionSourceReadRequest = Schema.Struct({
  bringBackId: TrimmedNonEmptyString,
  cursor: Schema.NullOr(SourcePageCursor),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_536 })),
});
export type ForkConclusionSourceReadRequest = typeof ForkConclusionSourceReadRequest.Type;
export const ForkStopRunCommand = "fork.stopRun";
export const ForkResumeQueueCommand = "fork.resumeQueue";
export const ForkClearQueueCommand = "fork.clearQueue";

export const ForkUserCommands = [
  ForkCreateNativeCommand,
  ForkCreateSummaryContinuationCommand,
  ForkUpdateModelOverrideCommand,
  ForkSendMessageCommand,
  ForkBringBackConclusionCommand,
  ForkStopRunCommand,
  ForkResumeQueueCommand,
  ForkClearQueueCommand,
] as const;

export const ForkMode = Schema.Literals(["native_fork", "summary_continuation"]);
export type ForkMode = typeof ForkMode.Type;

export const ForkStatus = Schema.Literals(["pending_native_fork", "active", "failed", "archived"]);
export type ForkStatus = typeof ForkStatus.Type;

export const ForkProjection = Schema.Struct({
  forkConversationId: ConversationId,
  remoteFocus: Schema.optionalKey(ForkRemoteFocus),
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
  composerContext: Schema.optionalKey(OrchestrationMessageContext),
  explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  heldQueueDisposition: Schema.optionalKey(ExecutionHeldQueueDisposition),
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

export const NativeForkUnavailableGuidance = Schema.Struct({
  kind: Schema.Literal("native_fork_unavailable"),
  originConversationId: ConversationId,
  originBindingId: BindingId,
  originProjectId: Schema.NullOr(ProjectId),
  suggestedCommand: Schema.Literal(ForkCreateSummaryContinuationCommand),
  message: TrimmedNonEmptyString,
});
export type NativeForkUnavailableGuidance = typeof NativeForkUnavailableGuidance.Type;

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
  NativeForkUnavailableGuidance,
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

const ForkControlTargetFields = {
  forkConversationId: ConversationId,
  botId: BotId,
  bindingId: BindingId,
  threadId: ThreadId,
};

export const ForkStopRunPayload = strictCommandStruct({
  forkConversationId: ConversationId,
  runId: RunId,
  expectedVersion: RunAttemptId,
  reason: Schema.optionalKey(Schema.String),
});
export type ForkStopRunPayload = typeof ForkStopRunPayload.Type;

export const ForkStopRunResult = Schema.Struct({
  ...ForkControlTargetFields,
  runId: RunId,
});
export type ForkStopRunResult = typeof ForkStopRunResult.Type;

export const ForkResumeQueuePayload = strictCommandStruct({
  forkConversationId: ConversationId,
  expectedPauseVersion: PositiveInt,
});
export type ForkResumeQueuePayload = typeof ForkResumeQueuePayload.Type;

export const ForkResumeQueueResult = Schema.Struct({
  ...ForkControlTargetFields,
  pauseVersion: PositiveInt,
  resumedRunIds: Schema.Array(RunId),
});
export type ForkResumeQueueResult = typeof ForkResumeQueueResult.Type;

export const ForkClearQueuePayload = ForkResumeQueuePayload;
export type ForkClearQueuePayload = typeof ForkClearQueuePayload.Type;

export const ForkClearQueueResult = Schema.Struct({
  ...ForkControlTargetFields,
  pauseVersion: PositiveInt,
  cancelledRunIds: Schema.Array(RunId),
});
export type ForkClearQueueResult = typeof ForkClearQueueResult.Type;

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
  [ForkStopRunCommand]: defineCommandDescriptor({
    command: ForkStopRunCommand,
    precondition: {},
    payload: ForkStopRunPayload,
    result: ForkStopRunResult,
  }),
  [ForkResumeQueueCommand]: defineCommandDescriptor({
    command: ForkResumeQueueCommand,
    precondition: {},
    payload: ForkResumeQueuePayload,
    result: ForkResumeQueueResult,
  }),
  [ForkClearQueueCommand]: defineCommandDescriptor({
    command: ForkClearQueueCommand,
    precondition: {},
    payload: ForkClearQueuePayload,
    result: ForkClearQueueResult,
  }),
} as const;

export const ForkCommand = Schema.Union([
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkCreateNativeCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkCreateSummaryContinuationCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkUpdateModelOverrideCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkSendMessageCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkBringBackConclusionCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkStopRunCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkResumeQueueCommand]),
  makeCommandEnvelopeSchema(ForkCommandDescriptors[ForkClearQueueCommand]),
]);
export type ForkCommand = typeof ForkCommand.Type;
