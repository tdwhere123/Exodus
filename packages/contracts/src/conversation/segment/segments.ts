import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { ProjectGrantRequest } from "../../access/project-grants/projectGrantRequest.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectGrantRequestId,
} from "../../protocol/identity/ids.ts";
import { SourceRevisionRef } from "../../source/catalog/sources.ts";

export const CompactionId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusCompactionId"));
export type CompactionId = typeof CompactionId.Type;

export const HandoffId = TrimmedNonEmptyString.pipe(Schema.brand("ExodusHandoffId"));
export type HandoffId = typeof HandoffId.Type;

export const SegmentSwitchProjectCommand = "segment.switchProject";
export const SegmentOpenNewCommand = "segment.openNew";
export const SegmentRestoreCommand = "segment.restore";
export const SegmentRestartCommand = "segment.restart";
export const SegmentConfirmRestartSummaryCommand = "segment.confirmRestartSummary";

export const SegmentUserCommands = [
  SegmentSwitchProjectCommand,
  SegmentOpenNewCommand,
  SegmentRestoreCommand,
  SegmentRestartCommand,
  SegmentConfirmRestartSummaryCommand,
] as const;

export const SegmentRestartMode = Schema.Literals(["clean", "with_summary"]);
export type SegmentRestartMode = typeof SegmentRestartMode.Type;

export const SegmentSwitchAction = Schema.Literals([
  "resumed",
  "created",
  "already_current",
  "restored",
  "restarted",
]);
export type SegmentSwitchAction = typeof SegmentSwitchAction.Type;

export const SegmentBindingView = Schema.Struct({
  matterId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  botId: BotId,
  conversationId: ConversationId,
  bindingId: BindingId,
  generation: PositiveInt,
  threadId: ThreadId,
  // Always business project identity; null represents projectless personal space.
  projectId: Schema.NullOr(ProjectId),
  status: Schema.Literals(["valid", "invalidated"]),
  invalidationReason: Schema.NullOr(TrimmedNonEmptyString),
  version: EntityVersion,
});
export type SegmentBindingView = typeof SegmentBindingView.Type;

export const SegmentSwitchProjectPayload = strictCommandStruct({
  matterId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
  createNew: Schema.optionalKey(Schema.Boolean),
});
export type SegmentSwitchProjectPayload = typeof SegmentSwitchProjectPayload.Type;

export const SegmentOpenNewPayload = strictCommandStruct({
  botId: BotId,
  projectId: Schema.NullOr(ProjectId),
});
export type SegmentOpenNewPayload = typeof SegmentOpenNewPayload.Type;

export const SegmentRestorePayload = strictCommandStruct({
  botId: BotId,
  bindingId: BindingId,
});
export type SegmentRestorePayload = typeof SegmentRestorePayload.Type;

export const SegmentRestartPayload = strictCommandStruct({
  botId: BotId,
  mode: Schema.optionalKey(SegmentRestartMode),
});
export type SegmentRestartPayload = typeof SegmentRestartPayload.Type;

export const SegmentConfirmRestartSummaryPayload = strictCommandStruct({
  botId: BotId,
  sourceBindingId: BindingId,
  compactionId: Schema.NullOr(CompactionId),
  includeRecentHistory: Schema.Boolean,
  explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
});
export type SegmentConfirmRestartSummaryPayload = typeof SegmentConfirmRestartSummaryPayload.Type;

export const ProjectGrantRequiredError = Schema.TaggedStruct("project_grant_required", {
  botId: BotId,
  projectId: ProjectId,
});
export type ProjectGrantRequiredError = typeof ProjectGrantRequiredError.Type;

export const SegmentProjectGrantRequired = Schema.Struct({
  kind: Schema.Literal("project_grant_required"),
  botId: BotId,
  projectId: ProjectId,
  currentBindingId: Schema.NullOr(BindingId),
  grantRequestId: Schema.optionalKey(ProjectGrantRequestId),
});
export type SegmentProjectGrantRequired = typeof SegmentProjectGrantRequired.Type;

export const SegmentProjectGrantPending = Schema.Struct({
  kind: Schema.Literal("project_grant_pending"),
  request: ProjectGrantRequest,
  currentBindingId: Schema.NullOr(BindingId),
});
export type SegmentProjectGrantPending = typeof SegmentProjectGrantPending.Type;

export const SegmentSwitchSuccess = Schema.Struct({
  kind: Schema.Literal("switched"),
  botId: BotId,
  conversationId: ConversationId,
  binding: SegmentBindingView,
  previousBindingId: Schema.NullOr(BindingId),
  action: SegmentSwitchAction,
  handoffPrepared: Schema.Boolean,
  handoffId: Schema.NullOr(HandoffId),
});
export type SegmentSwitchSuccess = typeof SegmentSwitchSuccess.Type;

export const SegmentSwitchResult = Schema.Union([
  SegmentSwitchSuccess,
  SegmentProjectGrantPending,
  SegmentProjectGrantRequired,
]);
export type SegmentSwitchResult = typeof SegmentSwitchResult.Type;

export const RestartSummaryConfirmationCardL1 = Schema.Struct({
  kind: Schema.Literal("restart_summary_confirmation"),
  conversationId: ConversationId,
  botId: BotId,
  sourceBindingId: BindingId,
  sourceThreadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  compactionId: Schema.NullOr(CompactionId),
  compactionSummaryPreview: Schema.NullOr(Schema.String),
  constituentSources: Schema.Array(SourceRevisionRef),
  recentTurnCount: NonNegativeInt,
  explicitSources: Schema.Array(SourceRevisionRef),
  hasBlockedSources: Schema.Boolean,
  blockedReason: Schema.NullOr(TrimmedNonEmptyString),
  defaultMode: SegmentRestartMode,
});
export type RestartSummaryConfirmationCardL1 = typeof RestartSummaryConfirmationCardL1.Type;

export const CompactionRecord = Schema.Struct({
  compactionId: CompactionId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  settledRunId: Schema.NullOr(RunId),
  providerThreadId: ProviderThreadId,
  sessionFile: Schema.NullOr(TrimmedNonEmptyString),
  piEntryId: TrimmedNonEmptyString,
  firstKeptEntryId: Schema.NullOr(TrimmedNonEmptyString),
  summaryText: Schema.String,
  coveredRunOrdinalFrom: NonNegativeInt,
  coveredRunOrdinalTo: NonNegativeInt,
  constituentSources: Schema.Array(SourceRevisionRef),
  beforeTokenCount: Schema.NullOr(NonNegativeInt),
  afterTokenCount: Schema.NullOr(NonNegativeInt),
  createdAt: IsoDateTime,
}).check(
  Schema.makeFilter((record) => record.coveredRunOrdinalTo >= record.coveredRunOrdinalFrom, {
    expected: "coveredRunOrdinalTo >= coveredRunOrdinalFrom",
  }),
);
export type CompactionRecord = typeof CompactionRecord.Type;

export const CompactionRecordSummary = Schema.Struct({
  compactionId: CompactionId,
  conversationId: ConversationId,
  bindingId: BindingId,
  threadId: ThreadId,
  piEntryId: TrimmedNonEmptyString,
  firstKeptEntryId: Schema.NullOr(TrimmedNonEmptyString),
  summaryPreview: Schema.String,
  coveredRunOrdinalFrom: NonNegativeInt,
  coveredRunOrdinalTo: NonNegativeInt,
  constituentSourceCount: NonNegativeInt,
  beforeTokenCount: Schema.NullOr(NonNegativeInt),
  afterTokenCount: Schema.NullOr(NonNegativeInt),
  createdAt: IsoDateTime,
});
export type CompactionRecordSummary = typeof CompactionRecordSummary.Type;

export const HandoffReason = Schema.Literals([
  "project_switch_resume",
  "restart_with_summary",
  "invalidation_replacement",
  "fork_summary_continuation",
]);
export type HandoffReason = typeof HandoffReason.Type;

export const HandoffExcludedSource = Schema.Struct({
  source: SourceRevisionRef,
  reason: TrimmedNonEmptyString,
});
export type HandoffExcludedSource = typeof HandoffExcludedSource.Type;

export const HandoffEvidence = Schema.Struct({
  handoffId: HandoffId,
  conversationId: ConversationId,
  sourceBindingId: Schema.NullOr(BindingId),
  targetBindingId: BindingId,
  targetRunId: Schema.NullOr(RunId),
  reason: HandoffReason,
  compactionId: Schema.NullOr(CompactionId),
  includedSources: Schema.Array(SourceRevisionRef),
  excludedSources: Schema.Array(HandoffExcludedSource),
  droppedMixedSummary: Schema.Boolean,
  summaryDroppedReason: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  deliveredAt: Schema.NullOr(IsoDateTime),
});
export type HandoffEvidence = typeof HandoffEvidence.Type;

export const HandoffEvidenceSummary = Schema.Struct({
  handoffId: HandoffId,
  conversationId: ConversationId,
  sourceBindingId: Schema.NullOr(BindingId),
  targetBindingId: BindingId,
  targetRunId: Schema.NullOr(RunId),
  reason: HandoffReason,
  compactionId: Schema.NullOr(CompactionId),
  includedSourceCount: NonNegativeInt,
  excludedSourceCount: NonNegativeInt,
  includedSources: Schema.Array(SourceRevisionRef),
  excludedSources: Schema.Array(HandoffExcludedSource),
  droppedMixedSummary: Schema.Boolean,
  summaryDroppedReason: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  deliveredAt: Schema.NullOr(IsoDateTime),
});
export type HandoffEvidenceSummary = typeof HandoffEvidenceSummary.Type;

export const SegmentRestartResult = Schema.Union([
  SegmentSwitchResult,
  RestartSummaryConfirmationCardL1,
]);
export type SegmentRestartResult = typeof SegmentRestartResult.Type;

export const SegmentCommandDescriptors = {
  [SegmentSwitchProjectCommand]: defineCommandDescriptor({
    command: SegmentSwitchProjectCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: SegmentSwitchProjectPayload,
    result: SegmentSwitchResult,
  }),
  [SegmentOpenNewCommand]: defineCommandDescriptor({
    command: SegmentOpenNewCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: SegmentOpenNewPayload,
    result: SegmentSwitchResult,
  }),
  [SegmentRestoreCommand]: defineCommandDescriptor({
    command: SegmentRestoreCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: SegmentRestorePayload,
    result: SegmentSwitchResult,
  }),
  [SegmentRestartCommand]: defineCommandDescriptor({
    command: SegmentRestartCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: SegmentRestartPayload,
    result: SegmentRestartResult,
  }),
  [SegmentConfirmRestartSummaryCommand]: defineCommandDescriptor({
    command: SegmentConfirmRestartSummaryCommand,
    precondition: { expectedVersion: Schema.NullOr(EntityVersion) },
    payload: SegmentConfirmRestartSummaryPayload,
    result: SegmentSwitchResult,
  }),
} as const;

export const SegmentCommand = Schema.Union([
  makeCommandEnvelopeSchema(SegmentCommandDescriptors[SegmentSwitchProjectCommand]),
  makeCommandEnvelopeSchema(SegmentCommandDescriptors[SegmentOpenNewCommand]),
  makeCommandEnvelopeSchema(SegmentCommandDescriptors[SegmentRestoreCommand]),
  makeCommandEnvelopeSchema(SegmentCommandDescriptors[SegmentRestartCommand]),
  makeCommandEnvelopeSchema(SegmentCommandDescriptors[SegmentConfirmRestartSummaryCommand]),
]);
export type SegmentCommand = typeof SegmentCommand.Type;
