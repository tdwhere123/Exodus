import * as Schema from "effect/Schema";
import { ExternalMcpTask } from "../../protocol/mcp/externalMcp.ts";

import {
  IsoDateTime,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { ProjectGrantRequest } from "../../access/project-grants/projectGrantRequest.ts";
import { RuntimeRequestAnswerActor } from "../../execution/records/runs.ts";
import {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  UserInputAttachments,
} from "../../execution/provider/providerPolicy.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { ExecutionBindingProjection, PiModelSelection } from "../../protocol/identity/domain.ts";
import { strictStruct } from "../../protocol/strictStruct.ts";
import { ExecutionSnapshotId, SkillId, ToolId } from "../../execution/binding/execution.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  MessageId,
  ObservationDeliveryId,
  WorkAttemptId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";
import {
  ProjectRelativePath,
  SourceOwner,
  SourceRevisionRef,
} from "../../source/catalog/sources.ts";
import {
  ForkRemoteFocus,
  HostGrantRequest,
  RemotePendingInteraction,
  RemoteRunLocator,
  WorkCompletionWake,
  WorkTargetEnvironmentId,
  WorkWorkspaceStrategy,
} from "./placement.ts";

export const WorkCancelCommand = "work.cancel";
export const WorkRetryCommand = "work.retry";
export const WorkMarkUiDeliveredCommand = "work.markUiDelivered";
export const WorkMarkUserViewedCommand = "work.markUserViewed";
export const WorkAnswerRuntimeRequestCommand = "work.answerRuntimeRequest";
export const WorkSetForkRemoteFocusCommand = "work.setForkRemoteFocus";
export const WorkDecideHostGrantCommand = "work.decideHostGrant";

export const WorkUserCommands = [
  WorkCancelCommand,
  WorkRetryCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkAnswerRuntimeRequestCommand,
  WorkSetForkRemoteFocusCommand,
  WorkDecideHostGrantCommand,
] as const;

export const WorkItemStatus = Schema.Literals([
  "open",
  "running",
  "completed",
  "cancelled",
  "waiting",
  "rejected",
]);
export type WorkItemStatus = typeof WorkItemStatus.Type;

export const WorkWaitingReason = Schema.Literals([
  "failed",
  "user_decision",
  "unknown_outcome",
  "project_grant_approval",
  "host_grant_approval",
]);
export type WorkWaitingReason = typeof WorkWaitingReason.Type;

export const WorkAttemptPhase = Schema.Literals([
  "accepted",
  "dispatch_unknown",
  "result_pending",
  "result_committed",
]);
export type WorkAttemptPhase = typeof WorkAttemptPhase.Type;

export const WorkLaunchMode = Schema.Literals(["parent_run_delegation", "idle_standalone"]);
export type WorkLaunchMode = typeof WorkLaunchMode.Type;

export const WorkAttemptTerminalOutcome = Schema.Literals([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "unknown",
]);
export type WorkAttemptTerminalOutcome = typeof WorkAttemptTerminalOutcome.Type;

export const WorkDeliveryKind = Schema.Literals([
  "result_published",
  "archived_late_result",
  "waiting_notice",
  "cancelled_notice",
]);
export type WorkDeliveryKind = typeof WorkDeliveryKind.Type;

export const WorkOriginInitiator = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
  Schema.Struct({ kind: Schema.Literal("automation"), deliveryId: ObservationDeliveryId }),
  Schema.Struct({
    kind: Schema.Literal("workflow_step"),
    runId: TrimmedNonEmptyString,
    stepName: TrimmedNonEmptyString,
  }),
]);
export type WorkOriginInitiator = typeof WorkOriginInitiator.Type;

export const WorkOrigin = Schema.Union([
  Schema.Struct({
    conversationId: ConversationId,
    bindingId: BindingId,
    messageId: Schema.NullOr(MessageId),
    initiator: Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
    audience: SourceOwner,
  }),
  Schema.Struct({
    conversationId: Schema.Null,
    bindingId: Schema.Null,
    messageId: Schema.Null,
    initiator: Schema.Struct({
      kind: Schema.Literal("automation"),
      deliveryId: ObservationDeliveryId,
    }),
    audience: SourceOwner,
  }),
  Schema.Struct({
    conversationId: Schema.Null,
    bindingId: Schema.Null,
    messageId: Schema.Null,
    initiator: Schema.Struct({
      kind: Schema.Literal("workflow_step"),
      runId: TrimmedNonEmptyString,
      stepName: TrimmedNonEmptyString,
    }),
    audience: SourceOwner,
  }),
]);
export type WorkOrigin = typeof WorkOrigin.Type;

const workItemFields = {
  workItemId: WorkItemId,
  hostGrantRequest: Schema.optionalKey(HostGrantRequest),
  title: Schema.NullOr(TrimmedNonEmptyString),
  goal: TrimmedNonEmptyString,
  completionCondition: TrimmedNonEmptyString,
  origin: WorkOrigin,
  responsibleBotId: BotId,
  projectId: Schema.NullOr(ProjectId),
  currentAttemptId: Schema.NullOr(WorkAttemptId),
  result: Schema.NullOr(SourceRevisionRef),
  artifacts: Schema.Array(SourceRevisionRef),
  causalRootId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  causalDepth: Schema.optionalKey(NonNegativeInt),
  targetEnvironmentId: Schema.optionalKey(WorkTargetEnvironmentId),
  remoteProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  workspaceStrategy: Schema.optionalKey(WorkWorkspaceStrategy),
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
};

export const WorkItem = Schema.Union([
  Schema.Struct({
    ...workItemFields,
    status: Schema.Literals(["open", "running", "completed", "cancelled"]),
  }),
  Schema.Struct({
    ...workItemFields,
    status: Schema.Literal("waiting"),
    waitingReason: WorkWaitingReason,
  }),
  Schema.Struct({
    ...workItemFields,
    status: Schema.Literal("rejected"),
    rejectionReason: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  }),
]);
export type WorkItem = typeof WorkItem.Type;
export const WorkItemProjection = WorkItem;
export type WorkItemProjection = WorkItem;

export const WorkAttempt = Schema.Struct({
  attemptId: WorkAttemptId,
  workItemId: WorkItemId,
  attemptOrdinal: PositiveInt,
  bindingId: BindingId,
  childThreadId: ThreadId,
  launchMode: WorkLaunchMode,
  parentRunId: Schema.NullOr(RunId),
  delegatedTaskId: Schema.NullOr(NodeId),
  // The native Run owns execution state and terminal outcome. Null means no Run was confirmed.
  runId: Schema.NullOr(RunId),
  executionSnapshotId: Schema.NullOr(ExecutionSnapshotId),
  phase: WorkAttemptPhase,
  terminalOutcome: Schema.NullOr(WorkAttemptTerminalOutcome),
  result: Schema.NullOr(SourceRevisionRef),
  failureReason: Schema.NullOr(TrimmedNonEmptyString),
  isArchivedLateResult: Schema.Boolean,
  targetEnvironmentId: Schema.optionalKey(WorkTargetEnvironmentId),
  remoteProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  workspaceStrategy: Schema.optionalKey(WorkWorkspaceStrategy),
  dispatchReceiptKey: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  remoteRun: Schema.optionalKey(Schema.NullOr(RemoteRunLocator)),
  completionWake: Schema.optionalKey(WorkCompletionWake),
  remoteAllowedToolIds: Schema.optionalKey(Schema.Array(ToolId)),
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).check(
  Schema.makeFilter(
    (attempt) =>
      (attempt.parentRunId !== null) === (attempt.launchMode === "parent_run_delegation") &&
      (attempt.delegatedTaskId === null || attempt.launchMode === "parent_run_delegation") &&
      (attempt.terminalOutcome !== null) === (attempt.phase === "result_committed") &&
      (!attempt.isArchivedLateResult || attempt.phase === "result_committed") &&
      (attempt.result === null || attempt.phase === "result_committed") &&
      (attempt.failureReason === null ||
        (attempt.terminalOutcome !== null && attempt.terminalOutcome !== "completed")),
    { expected: "a consistent WorkAttempt launch mode, phase, and outcome" },
  ),
);
export type WorkAttempt = typeof WorkAttempt.Type;
// Keep peer output and authorization private. Read a patch on demand by attempt id.
export const WorkAttemptProjection = WorkAttempt.mapFields(
  ({ remoteRun: _receipt, ...fields }) => ({
    ...fields,
    remoteWorkspacePath: Schema.optionalKey(TrimmedNonEmptyString),
    remoteDiff: Schema.optionalKey(Schema.Literals(["changed", "unchanged", "unavailable"])),
    remotePendingInteractions: Schema.optionalKey(Schema.Array(RemotePendingInteraction)),
  }),
  { unsafePreserveChecks: true },
);
export type WorkAttemptProjection = typeof WorkAttemptProjection.Type;

export const WorkDeliveryProjection = Schema.Struct({
  deliveryId: DeliveryId,
  workItemId: WorkItemId,
  attemptId: WorkAttemptId,
  targetConversationId: Schema.NullOr(ConversationId),
  targetBindingId: Schema.NullOr(BindingId),
  kind: WorkDeliveryKind,
  result: Schema.NullOr(SourceRevisionRef),
  publishedAt: IsoDateTime,
  uiDeliveredAt: Schema.NullOr(IsoDateTime),
  userViewedAt: Schema.NullOr(IsoDateTime),
  // Strictly non-null only when an actual parent Run observed this delivery.
  observedByRunId: Schema.NullOr(RunId),
  observedAt: Schema.NullOr(IsoDateTime),
  version: EntityVersion,
}).check(
  Schema.makeFilter(
    (delivery) =>
      (delivery.targetConversationId !== null) === (delivery.targetBindingId !== null) &&
      (delivery.observedByRunId !== null) === (delivery.observedAt !== null),
    { expected: "target binding pair and parent observation timestamps to stay paired" },
  ),
);
export type WorkDeliveryProjection = typeof WorkDeliveryProjection.Type;
export const WorkDelivery = WorkDeliveryProjection;
export type WorkDelivery = WorkDeliveryProjection;

/** Exact selected Work metadata, not a separate execution or source-content authority. */
export const WorkDetailRequest = strictStruct({ workItemId: WorkItemId });
export type WorkDetailRequest = typeof WorkDetailRequest.Type;
export const WorkDetailFound = strictStruct({
  kind: Schema.Literal("found"),
  workItem: WorkItemProjection,
  currentAttempt: Schema.NullOr(WorkAttemptProjection),
  latestDelivery: Schema.NullOr(WorkDeliveryProjection),
  workerBinding: Schema.NullOr(ExecutionBindingProjection),
});
export type WorkDetailFound = typeof WorkDetailFound.Type;
export const WorkDetailResponse = Schema.Union([
  WorkDetailFound,
  strictStruct({ kind: Schema.Literals(["not_found", "denied"]) }),
]);
export type WorkDetailResponse = typeof WorkDetailResponse.Type;

export const WorkDelegationRowL1 = Schema.Struct({
  kind: Schema.Literal("work_delegation"),
  workItemId: WorkItemId,
  currentAttemptId: Schema.NullOr(WorkAttemptId),
  responsibleBotId: BotId,
  originConversationId: Schema.NullOr(ConversationId),
  originBindingId: Schema.NullOr(BindingId),
  originMessageId: Schema.NullOr(MessageId),
  title: TrimmedNonEmptyString,
  goal: TrimmedNonEmptyString,
  completionCondition: TrimmedNonEmptyString,
  projectId: Schema.NullOr(ProjectId),
  status: WorkItemStatus,
  waitingReason: Schema.NullOr(WorkWaitingReason),
  rejectionReason: Schema.NullOr(Schema.String),
  result: Schema.NullOr(SourceRevisionRef),
  artifacts: Schema.Array(SourceRevisionRef),
  latestDeliveryId: Schema.NullOr(DeliveryId),
  publishedAt: Schema.NullOr(IsoDateTime),
  uiDeliveredAt: Schema.NullOr(IsoDateTime),
  userViewedAt: Schema.NullOr(IsoDateTime),
  hasPendingHumanRequest: Schema.Boolean,
  version: EntityVersion,
}).check(
  Schema.makeFilter(
    (row) =>
      (row.originConversationId !== null) === (row.originBindingId !== null) &&
      (row.waitingReason !== null) === (row.status === "waiting") &&
      (row.rejectionReason === null || row.status === "rejected"),
    {
      expected:
        "paired origin handles, waitingReason iff status is waiting, and rejectionReason only when rejected",
    },
  ),
);
export type WorkDelegationRowL1 = typeof WorkDelegationRowL1.Type;

export const WorkerRequiredArtifacts = Schema.Array(
  Schema.Struct({
    path: ProjectRelativePath,
    sha256: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  }),
).check(Schema.isMaxLength(20));

export const StartWorkerPayload = strictCommandStruct({
  origin: WorkOrigin,
  responsibleBotId: BotId,
  projectId: Schema.NullOr(ProjectId),
  goal: TrimmedNonEmptyString,
  completionCondition: TrimmedNonEmptyString,
  requiredArtifacts: Schema.optionalKey(WorkerRequiredArtifacts),
  /** A local, formal workflow step only. Work admission verifies the trusted actor. */
  outputSchema: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  prompt: TrimmedNonEmptyString,
  title: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  modelSelection: Schema.optionalKey(PiModelSelection),
  explicitSources: Schema.optionalKey(Schema.Array(SourceRevisionRef)),
  allowedToolIds: Schema.optionalKey(Schema.Array(ToolId)),
  externalMcp: Schema.optionalKey(ExternalMcpTask),
  allowedSkillIds: Schema.optionalKey(Schema.Array(SkillId)),
  parentRunId: Schema.optionalKey(Schema.NullOr(RunId)),
  causalRootId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  causalDepth: Schema.optionalKey(NonNegativeInt),
  targetEnvironmentId: Schema.optionalKey(WorkTargetEnvironmentId),
  remoteProjectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  workspaceStrategy: Schema.optionalKey(WorkWorkspaceStrategy),
});
export type StartWorkerPayload = typeof StartWorkerPayload.Type;

export const WorkProjectGrantRequired = Schema.Struct({
  kind: Schema.Literal("project_grant_required"),
  botId: BotId,
  projectId: ProjectId,
});
export type WorkProjectGrantRequired = typeof WorkProjectGrantRequired.Type;

export const WorkProjectGrantPending = Schema.Struct({
  kind: Schema.Literal("project_grant_pending"),
  request: ProjectGrantRequest,
  workItem: WorkItem,
});
export type WorkProjectGrantPending = typeof WorkProjectGrantPending.Type;

export const WorkHostGrantPending = Schema.Struct({
  kind: Schema.Literal("host_grant_pending"),
  request: HostGrantRequest,
  workItem: WorkItem,
});
export type WorkHostGrantPending = typeof WorkHostGrantPending.Type;

export const StartWorkerResult = Schema.Struct({
  workItem: WorkItem,
  attempt: WorkAttempt,
  workerBindingId: BindingId,
  childThreadId: ThreadId,
});
export type StartWorkerResult = typeof StartWorkerResult.Type;

export const StartWorkerCommandResult = Schema.Union([
  StartWorkerResult,
  WorkProjectGrantPending,
  WorkProjectGrantRequired,
  WorkHostGrantPending,
]);
export type StartWorkerCommandResult = typeof StartWorkerCommandResult.Type;

export const CancelWorkPayload = strictCommandStruct({
  workItemId: WorkItemId,
  expectedVersion: EntityVersion,
});
export type CancelWorkPayload = typeof CancelWorkPayload.Type;

export const CancelWorkResult = Schema.Struct({
  workItem: WorkItem,
  cancelledAttempt: Schema.NullOr(WorkAttempt),
  delivery: Schema.NullOr(WorkDeliveryProjection),
});
export type CancelWorkResult = typeof CancelWorkResult.Type;

export const RetryWorkPayload = strictCommandStruct({
  workItemId: WorkItemId,
  expectedVersion: EntityVersion,
  prompt: Schema.optionalKey(TrimmedNonEmptyString),
  modelSelection: Schema.optionalKey(PiModelSelection),
});
export type RetryWorkPayload = typeof RetryWorkPayload.Type;

export const RetryWorkResult = Schema.Struct({
  workItem: WorkItem,
  attempt: WorkAttempt,
  workerBindingId: BindingId,
  childThreadId: ThreadId,
});
export type RetryWorkResult = typeof RetryWorkResult.Type;

export const MarkWorkDeliveryUiDeliveredPayload = strictCommandStruct({
  deliveryId: DeliveryId,
  expectedVersion: Schema.optionalKey(EntityVersion),
  deliveredAt: Schema.optionalKey(IsoDateTime),
});
export type MarkWorkDeliveryUiDeliveredPayload = typeof MarkWorkDeliveryUiDeliveredPayload.Type;

export const MarkWorkDeliveryUserViewedPayload = strictCommandStruct({
  deliveryId: DeliveryId,
  expectedVersion: Schema.optionalKey(EntityVersion),
  viewedAt: Schema.optionalKey(IsoDateTime),
});
export type MarkWorkDeliveryUserViewedPayload = typeof MarkWorkDeliveryUserViewedPayload.Type;

export const MarkWorkDeliveryReceiptResult = Schema.Struct({
  delivery: WorkDeliveryProjection,
});
export type MarkWorkDeliveryReceiptResult = typeof MarkWorkDeliveryReceiptResult.Type;

export const WorkRuntimeRequestResponse = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("approval"),
    decision: ProviderApprovalDecision,
    feedback: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("user_input"),
    answers: ProviderUserInputAnswers,
    attachmentsByQuestionId: Schema.optionalKey(UserInputAttachments),
  }),
]);
export type WorkRuntimeRequestResponse = typeof WorkRuntimeRequestResponse.Type;

export const AnswerWorkRuntimeRequestPayload = strictCommandStruct({
  workItemId: WorkItemId,
  attemptId: WorkAttemptId,
  childThreadId: ThreadId,
  runtimeRequestId: RuntimeRequestId,
  response: WorkRuntimeRequestResponse,
  answeredBy: Schema.optionalKey(Schema.NullOr(RuntimeRequestAnswerActor)),
});
export type AnswerWorkRuntimeRequestPayload = typeof AnswerWorkRuntimeRequestPayload.Type;

export const SetForkRemoteFocusPayload = strictCommandStruct({
  bindingId: BindingId,
  defaultTargetEnvironmentId: WorkTargetEnvironmentId,
  defaultRemoteProjectId: Schema.NullOr(ProjectId),
});
export type SetForkRemoteFocusPayload = typeof SetForkRemoteFocusPayload.Type;

export const SetForkRemoteFocusResult = Schema.Struct({
  focus: Schema.NullOr(ForkRemoteFocus),
});
export type SetForkRemoteFocusResult = typeof SetForkRemoteFocusResult.Type;

export const DecideHostGrantPayload = strictCommandStruct({
  requestId: TrimmedNonEmptyString,
  decision: Schema.Literals(["approve", "reject"]),
});
export type DecideHostGrantPayload = typeof DecideHostGrantPayload.Type;

export const DecideHostGrantResult = Schema.Struct({
  request: HostGrantRequest,
  workItem: WorkItem,
});
export type DecideHostGrantResult = typeof DecideHostGrantResult.Type;

export const AnswerWorkRuntimeRequestResult = Schema.Struct({
  workItemId: WorkItemId,
  attemptId: WorkAttemptId,
  childThreadId: ThreadId,
  runtimeRequestId: RuntimeRequestId,
  alreadyResolved: Schema.Boolean,
});
export type AnswerWorkRuntimeRequestResult = typeof AnswerWorkRuntimeRequestResult.Type;

export function deriveWorkDelegationRowL1(input: {
  readonly workItem: WorkItem;
  readonly latestDelivery: WorkDeliveryProjection | null;
  readonly hasPendingHumanRequest: boolean;
}): WorkDelegationRowL1 {
  const { workItem, latestDelivery, hasPendingHumanRequest } = input;
  return {
    kind: "work_delegation",
    workItemId: workItem.workItemId,
    currentAttemptId: workItem.currentAttemptId,
    responsibleBotId: workItem.responsibleBotId,
    originConversationId: workItem.origin.conversationId,
    originBindingId: workItem.origin.bindingId,
    originMessageId: workItem.origin.messageId,
    title: workItem.title ?? workItem.goal,
    goal: workItem.goal,
    completionCondition: workItem.completionCondition,
    projectId: workItem.projectId,
    status: workItem.status,
    waitingReason: workItem.status === "waiting" ? workItem.waitingReason : null,
    rejectionReason: workItem.status === "rejected" ? (workItem.rejectionReason ?? null) : null,
    result: workItem.result,
    artifacts: workItem.artifacts,
    latestDeliveryId: latestDelivery?.deliveryId ?? null,
    publishedAt: latestDelivery?.publishedAt ?? null,
    uiDeliveredAt: latestDelivery?.uiDeliveredAt ?? null,
    userViewedAt: latestDelivery?.userViewedAt ?? null,
    hasPendingHumanRequest,
    version: workItem.version,
  };
}

export const WorkCommandDescriptors = {
  [WorkCancelCommand]: defineCommandDescriptor({
    command: WorkCancelCommand,
    precondition: {},
    payload: CancelWorkPayload,
    result: CancelWorkResult,
  }),
  [WorkRetryCommand]: defineCommandDescriptor({
    command: WorkRetryCommand,
    precondition: {},
    payload: RetryWorkPayload,
    result: RetryWorkResult,
  }),
  [WorkMarkUiDeliveredCommand]: defineCommandDescriptor({
    command: WorkMarkUiDeliveredCommand,
    precondition: {},
    payload: MarkWorkDeliveryUiDeliveredPayload,
    result: MarkWorkDeliveryReceiptResult,
  }),
  [WorkMarkUserViewedCommand]: defineCommandDescriptor({
    command: WorkMarkUserViewedCommand,
    precondition: {},
    payload: MarkWorkDeliveryUserViewedPayload,
    result: MarkWorkDeliveryReceiptResult,
  }),
  [WorkAnswerRuntimeRequestCommand]: defineCommandDescriptor({
    command: WorkAnswerRuntimeRequestCommand,
    precondition: {},
    payload: AnswerWorkRuntimeRequestPayload,
    result: AnswerWorkRuntimeRequestResult,
  }),
  [WorkSetForkRemoteFocusCommand]: defineCommandDescriptor({
    command: WorkSetForkRemoteFocusCommand,
    precondition: {},
    payload: SetForkRemoteFocusPayload,
    result: SetForkRemoteFocusResult,
  }),
  [WorkDecideHostGrantCommand]: defineCommandDescriptor({
    command: WorkDecideHostGrantCommand,
    precondition: {},
    payload: DecideHostGrantPayload,
    result: DecideHostGrantResult,
  }),
} as const;

export const WorkCommand = Schema.Union([
  makeCommandEnvelopeSchema(WorkCommandDescriptors[WorkCancelCommand]),
  makeCommandEnvelopeSchema(WorkCommandDescriptors[WorkRetryCommand]),
  makeCommandEnvelopeSchema(WorkCommandDescriptors[WorkMarkUiDeliveredCommand]),
  makeCommandEnvelopeSchema(WorkCommandDescriptors[WorkMarkUserViewedCommand]),
  makeCommandEnvelopeSchema(WorkCommandDescriptors[WorkAnswerRuntimeRequestCommand]),
  makeCommandEnvelopeSchema(WorkCommandDescriptors[WorkSetForkRemoteFocusCommand]),
  makeCommandEnvelopeSchema(WorkCommandDescriptors[WorkDecideHostGrantCommand]),
]);
export type WorkCommand = typeof WorkCommand.Type;
