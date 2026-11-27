import * as Schema from "effect/Schema";

import { AuthMcpClientAccess } from "../../../access/session/auth.ts";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  NonNegativeInt,
  PlanId,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../../protocol/identity/baseSchemas.ts";
import { ChatAttachment } from "../../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../../content/attachment/composerContext.ts";
import { ModelSelection } from "../../provider/modelSelection.ts";
import {
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  UserInputAttachments,
} from "../../provider/providerPolicy.ts";
import {
  OrchestrationV2CreationFields,
  OrchestrationV2IdleCompaction,
  OrchestrationV2LinkedSender,
  OrchestrationV2Notification,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "./v2Primitives.ts";
import {
  OrchestrationV2ProviderFailure,
  RuntimeRequestAnswerActor,
} from "./v2RunRecords.ts";
import { OrchestrationV2HeldQueueDisposition } from "./v2ThreadRecords.ts";
import {
  OrchestrationV2LinkRequestStatus,
  OrchestrationV2SecretRequestDelivery,
  OrchestrationV2SecretRequestField,
  OrchestrationV2SecretRequestStatus,
} from "./v2TurnItems.ts";

export const OrchestrationV2ExecutionCommandMembers = [
  Schema.Struct({
    type: Schema.Literal("thread.stop"),
    commandId: CommandId,
    threadId: ThreadId,
    reason: Schema.optional(Schema.String),
    /**
     * False when the caller stops the thread's delegated tasks itself, as the server's tree walks
     * do under their caller's dispatch limit. Otherwise Stop also stops every task under the thread.
     */
    stopDelegatedTasks: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("message.dispatch"),
    notification: Schema.optional(OrchestrationV2Notification),
    ...OrchestrationV2CreationFields,
    scheduledTaskId: Schema.optional(ScheduledTaskId),
    senderThreadId: Schema.optional(ThreadId),
    linkedSender: Schema.optional(OrchestrationV2LinkedSender),
    idleCompaction: Schema.optional(OrchestrationV2IdleCompaction),
    /** Start a new provider session without the thread's earlier context. Never steers. */
    freshContext: Schema.optional(Schema.Boolean),
    /** Asks the run for a result as data matching this JSON Schema. Never steers. */
    outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    commandId: CommandId,
    threadId: ThreadId,
    messageId: MessageId,
    text: Schema.String,
    context: Schema.optional(OrchestrationMessageContext),
    attachments: Schema.Array(ChatAttachment),
    titleSeed: Schema.optional(TrimmedNonEmptyString),
    modelSelection: Schema.optional(ModelSelection),
    sourcePlanRef: Schema.optional(Schema.Struct({ threadId: ThreadId, planId: PlanId })),
    restartContinuationOfRunId: Schema.optional(RunId),
    usageLimitContinuationOfRunId: Schema.optional(RunId),
    manualContinuationOfRunId: Schema.optional(RunId),
    steerFollowUpOfRunId: Schema.optional(RunId),
    usageLimitRecoveryRequestId: Schema.optional(CommandId),
    deliveryIntent: Schema.optional(Schema.Literals(["auto", "steer", "restart"])),
    heldQueueDisposition: Schema.optional(OrchestrationV2HeldQueueDisposition),
    delegatedCompletion: Schema.optional(
      Schema.Struct({
        parentRunId: RunId,
        generation: PositiveInt,
        taskIds: Schema.Array(NodeId),
      }),
    ),
    dispatchMode: Schema.Union([
      Schema.Struct({
        type: Schema.Literal("defer_start"),
        workspaceStrategy: Schema.optional(OrchestrationV2ThreadLaunchWorkspaceStrategy),
      }),
      Schema.Struct({ type: Schema.Literal("steer_active"), targetRunId: RunId }),
      Schema.Struct({ type: Schema.Literal("restart_active"), targetRunId: RunId }),
      Schema.Struct({ type: Schema.Literal("queue_after_active") }),
      Schema.Struct({ type: Schema.Literal("start_immediately") }),
    ]),
  }),
  Schema.Struct({
    type: Schema.Literal("prepared-run.release"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("notification.delivery.accept"),
    commandId: CommandId,
    threadId: ThreadId,
    messageId: MessageId,
  }),
  Schema.Struct({
    type: Schema.Literal("prepared-run.progress"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    phase: Schema.Literals(["worktree", "setup"]),
  }),
  Schema.Struct({
    type: Schema.Literal("prepared-run.fail"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    failure: OrchestrationV2ProviderFailure,
  }),
  Schema.Struct({
    type: Schema.Literal("prepared-run.retry"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("run.interrupt"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    reason: Schema.optional(Schema.String),
    /** The attempt identity is the version of the execution being stopped. */
    expectedVersion: Schema.optionalKey(RunAttemptId),
  }),
  Schema.Struct({
    type: Schema.Literal("queued-message.promote-to-steer"),
    commandId: CommandId,
    threadId: ThreadId,
    queuedRunId: RunId,
    targetRunId: RunId,
    expectedRevision: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("queue.resume"),
    commandId: CommandId,
    threadId: ThreadId,
    expectedPauseVersion: Schema.optionalKey(PositiveInt),
  }),
  Schema.Struct({
    type: Schema.Literal("queued-run.start"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
  }),
  Schema.Struct({
    type: Schema.Literal("queue.clear"),
    commandId: CommandId,
    threadId: ThreadId,
    expectedPauseVersion: Schema.optionalKey(PositiveInt),
  }),
  Schema.Struct({
    type: Schema.Literal("queued-run.cancel"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    expectedRevision: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("queued-run.edit"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    expectedRevision: NonNegativeInt,
    text: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    commandId: CommandId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    decision: Schema.optional(ProviderApprovalDecision),
    feedback: Schema.optional(Schema.String),
    answers: Schema.optional(ProviderUserInputAnswers),
    attachmentsByQuestionId: Schema.optional(UserInputAttachments),
    answeredBy: Schema.optional(Schema.NullOr(RuntimeRequestAnswerActor)),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.user-input.dismiss"),
    commandId: CommandId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  }),
  Schema.Struct({
    type: Schema.Literal("checkpoint.rollback"),
    restoreFiles: Schema.optional(Schema.Boolean),
    commandId: CommandId,
    threadId: ThreadId,
    scopeId: CheckpointScopeId,
    checkpointId: CheckpointId,
  }),
] as const;

export const OrchestrationV2ExecutionInternalCommandMembers = [
  Schema.Struct({
    type: Schema.Literal("queue.reconcile-steer-clear"),
    commandId: CommandId,
    threadId: ThreadId,
    interruptCommandId: CommandId,
    outcome: Schema.Union([
      Schema.Struct({
        status: Schema.Literal("cleared"),
        unreadMessageIds: Schema.Array(MessageId),
      }),
      Schema.Struct({ status: Schema.Literal("unknown") }),
    ]),
  }),
  // The server issues this after checking the value against the run's declared schema.
  Schema.Struct({
    type: Schema.Literal("run.output.submit"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    value: Schema.Json,
    requireActiveRun: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("checkpoint.rollback.fail"),
    commandId: CommandId,
    threadId: ThreadId,
    requestId: CommandId,
    message: TrimmedNonEmptyString,
  }),
  /** Delivering the answer to request `requestId` failed on its last attempt. */
  Schema.Struct({
    type: Schema.Literal("runtime-request.delivery.fail"),
    commandId: CommandId,
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  }),
  /** The provider did not confirm a Stop of this turn in time. */
  Schema.Struct({
    type: Schema.Literal("thread.interrupt.unresponsive"),
    commandId: CommandId,
    threadId: ThreadId,
    providerThreadId: ProviderThreadId,
    providerTurnId: ProviderTurnId,
  }),
  /**
   * Internal so no client can mark a request saved without the value being
   * stored.
   */
  Schema.Struct({
    type: Schema.Literal("secret_request.record"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    nodeId: NodeId,
    turnItemId: TurnItemId,
    label: TrimmedNonEmptyString,
    reason: Schema.String,
    url: Schema.optional(Schema.String),
    placeholder: Schema.optional(Schema.String),
    delivery: Schema.optional(OrchestrationV2SecretRequestDelivery),
    fields: Schema.optional(Schema.Array(OrchestrationV2SecretRequestField)),
    secretStatus: OrchestrationV2SecretRequestStatus,
  }),
  /**
   * Records or updates a link an agent asked the user to make. Internal so no
   * client can mark a request linked without the link being made.
   */
  Schema.Struct({
    type: Schema.Literal("link_request.record"),
    commandId: CommandId,
    threadId: ThreadId,
    runId: RunId,
    nodeId: NodeId,
    turnItemId: TurnItemId,
    url: Schema.optional(TrimmedNonEmptyString),
    reason: Schema.String,
    environmentId: Schema.optional(EnvironmentId),
    label: Schema.optional(Schema.String),
    hint: Schema.optional(Schema.String),
    requestedAccess: Schema.optional(AuthMcpClientAccess),
    linkStatus: OrchestrationV2LinkRequestStatus,
    linkedEnvironmentId: Schema.optional(EnvironmentId),
    linkedLabel: Schema.optional(Schema.String),
    linkedAccess: Schema.optional(AuthMcpClientAccess),
    failure: Schema.optional(Schema.String),
    /**
     * Cards still being answered when this one linked. Their own answers end
     * them, so the link leaves them open; never stored on a card.
     */
    answeringTurnItemIds: Schema.optional(Schema.Array(TurnItemId)),
    /** Tells the agent how the card ended, in the same commit that closes it. */
    wake: Schema.optional(
      Schema.Struct({
        messageId: MessageId,
        text: Schema.String,
        notification: OrchestrationV2Notification,
      }),
    ),
  }),
] as const;

export const OrchestrationV2DispatchCommandResult = Schema.Struct({
  sequence: NonNegativeInt,
});
export type OrchestrationV2DispatchCommandResult = typeof OrchestrationV2DispatchCommandResult.Type;

export class OrchestrationV2DispatchCommandError extends Schema.TaggedError<OrchestrationV2DispatchCommandError>()(
  "OrchestrationV2DispatchCommandError",
  {
    commandId: CommandId,
    commandType: Schema.String,
    message: Schema.String,
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const OrchestrationV2ForceStopThreadInput = Schema.Struct({
  threadId: ThreadId,
  /** The run the user saw ignore Stop; Force stop refuses once a newer run has started. */
  runId: Schema.optionalKey(RunId),
});
export type OrchestrationV2ForceStopThreadInput = typeof OrchestrationV2ForceStopThreadInput.Type;

export const OrchestrationV2ForceStopThreadResult = Schema.Struct({
  /**
   * `killed`: its own agent processes were killed. `released`: its provider session was torn
   * down (killing the agent's process group) or handed to its newer run. `releasing`: teardown
   * continues on the server. `shared`: the agent process also works for `sharedWithThreadIds`,
   * so only this thread's turn was ended.
   */
  outcome: Schema.Literals(["killed", "released", "releasing", "shared"]),
  sharedWithThreadIds: Schema.Array(ThreadId),
});
export type OrchestrationV2ForceStopThreadResult = typeof OrchestrationV2ForceStopThreadResult.Type;

export class OrchestrationV2ForceStopThreadError extends Schema.TaggedError<OrchestrationV2ForceStopThreadError>()(
  "OrchestrationV2ForceStopThreadError",
  {
    threadId: ThreadId,
    /** `superseded`: a newer run started since the user asked; nothing was stopped. */
    reason: Schema.optional(Schema.Literal("superseded")),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === "superseded"
      ? "A new turn started, so nothing was force stopped."
      : "Failed to force stop the agent.";
  }
}

export const EffectOutboxOutcomeCode = Schema.Literals([
  "succeeded",
  "denied",
  "failed",
  "cancelled",
  "unreadable",
  "unknown_native_effect",
]);
export type EffectOutboxOutcomeCode = typeof EffectOutboxOutcomeCode.Type;

export const CommandReceiptProofTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
]);
export type CommandReceiptProofTarget = typeof CommandReceiptProofTarget.Type;

export const CommandReceiptResultProofOutcome = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("accepted"),
    detail: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({ kind: Schema.Literal("resumed"), resumedRunIds: Schema.Array(RunId) }),
  Schema.Struct({ kind: Schema.Literal("cleared"), cancelledRunIds: Schema.Array(RunId) }),
  Schema.Struct({ kind: Schema.Literal("rejected"), error: Schema.String }),
]);
export type CommandReceiptResultProofOutcome = typeof CommandReceiptResultProofOutcome.Type;

export const CommandReceiptResultProof = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  commandType: TrimmedNonEmptyString,
  target: CommandReceiptProofTarget,
  outcome: CommandReceiptResultProofOutcome,
  queueVersion: Schema.NullOr(NonNegativeInt),
  pauseVersion: Schema.NullOr(PositiveInt),
  affectedRunIds: Schema.Array(RunId),
});
export type CommandReceiptResultProof = typeof CommandReceiptResultProof.Type;

export const CommandReceiptResultProofJson = Schema.fromJsonString(CommandReceiptResultProof);
