import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  CheckpointId,
  CheckpointScopeId,
  ContextHandoffId,
  ContextTransferId,
  IsoDateTime,
  MessageId,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import { ModelSelection } from "../provider/modelSelection.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
} from "../../protocol/identity/providerInstance.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import {
  ProviderApprovalDecision,
  ProviderRequestKind,
  ProviderUserInputAnswers,
} from "../provider/providerPolicy.ts";
import { ThreadTokenUsageSnapshot, TurnTokenUsage } from "../provider/providerRuntime.ts";
import {
  ExecutionDelegatedCompletionCohort,
  ExecutionPendingBackgroundTask,
  ExecutionRestartCancelledBackgroundWork,
} from "./delegation.ts";
import {
  ExecutionProviderCapabilities,
  ExecutionProviderRef,
  ExecutionProviderTurnTokenUsage,
  ExecutionRunStatus,
  ExecutionThreadLaunchWorkspaceStrategy,
} from "./primitives.ts";

/** What a run returned as data: a value the server accepted against the run's `outputSchema`. */
export const ExecutionRunOutput = Schema.Struct({
  value: Schema.Json,
  // A string, not a DateTime: the run's JSON form only converts its own top-level dates.
  submittedAt: IsoDateTime,
});
export type ExecutionRunOutput = typeof ExecutionRunOutput.Type;

export const ExecutionRun = Schema.Struct({
  id: RunId,
  threadId: ThreadId,
  ordinal: PositiveInt,
  providerInstanceId: ProviderInstanceId,
  modelSelection: ModelSelection,
  providerThreadId: Schema.NullOr(ProviderThreadId),
  userMessageId: MessageId,
  rootNodeId: Schema.NullOr(NodeId),
  activeAttemptId: Schema.NullOr(RunAttemptId),
  status: ExecutionRunStatus,
  queuePosition: Schema.optional(Schema.NullOr(PositiveInt)),
  /** Queued item identity is this run's host-allocated id. Edits increment its revision. */
  queueRevision: Schema.optionalKey(NonNegativeInt),
  queueHeld: Schema.optional(Schema.Boolean),
  steerWhenReadyRunId: Schema.optional(RunId),
  requestedAt: Schema.DateTimeUtc,
  startedAt: Schema.NullOr(Schema.DateTimeUtc),
  completedAt: Schema.NullOr(Schema.DateTimeUtc),
  checkpointId: Schema.NullOr(CheckpointId),
  contextHandoffId: Schema.NullOr(ContextHandoffId),
  restartContinuationOfRunId: Schema.optional(RunId),
  manualContinuationOfRunId: Schema.optional(RunId),
  usageLimitContinuationOfRunId: Schema.optional(RunId),
  delegatedTaskId: Schema.optional(NodeId),
  workStartedAt: Schema.optional(Schema.DateTimeUtc),
  restartCancelledBackgroundWork: Schema.optional(
    Schema.Array(ExecutionRestartCancelledBackgroundWork),
  ),
  delegatedCompletion: Schema.optional(ExecutionDelegatedCompletionCohort),
  workspacePreparation: Schema.optional(ExecutionThreadLaunchWorkspaceStrategy),
  /** Provider process at startup. Never inferred from a thread, project, or queued target. */
  executionLocation: Schema.optionalKey(
    Schema.Struct({ host: TrimmedNonEmptyString, cwd: TrimmedNonEmptyString }),
  ),
  /** Starts a new provider conversation; earlier runs stay visible but never reach the provider. */
  freshContext: Schema.optional(Schema.Boolean),
  /** The JSON Schema of the result this run was asked to return as data. */
  outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  /**
   * Its own field, written by its own event: lifecycle writers hold a copy of the run from when
   * the turn started, and their updates must not put an unanswered run back.
   */
  output: Schema.optional(ExecutionRunOutput),
});
export type ExecutionRun = typeof ExecutionRun.Type;

export const ExecutionRunOutputSubmitted = Schema.Struct({
  runId: RunId,
  output: ExecutionRunOutput,
});
export type ExecutionRunOutputSubmitted = typeof ExecutionRunOutputSubmitted.Type;

export function executionRunWorkStartedAt(
  run: Pick<ExecutionRun, "workStartedAt" | "startedAt" | "requestedAt">,
): ExecutionRun["requestedAt"] {
  return run.workStartedAt ?? run.startedAt ?? run.requestedAt;
}

/**
 * Preserves independently owned run fields across whole-row upserts:
 * output (owned by run.output-submitted), delegatedCompletion (omitted => keep, provided => replace),
 * and restartCancelledBackgroundWork (omitted => keep, provided or [] => replace/clear).
 */
export function mergeExecutionRunUpsert(
  known: ExecutionRun | undefined,
  incoming: ExecutionRun,
): ExecutionRun {
  if (known === undefined) return incoming;
  const output = known.output !== undefined ? known.output : incoming.output;
  const delegatedCompletion =
    incoming.delegatedCompletion !== undefined
      ? incoming.delegatedCompletion
      : known.delegatedCompletion;
  const restartCancelledBackgroundWork =
    incoming.restartCancelledBackgroundWork !== undefined
      ? incoming.restartCancelledBackgroundWork
      : known.restartCancelledBackgroundWork;
  return {
    ...incoming,
    ...(output === undefined ? {} : { output }),
    ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
    ...(restartCancelledBackgroundWork === undefined ? {} : { restartCancelledBackgroundWork }),
  };
}

export const ExecutionRunAttempt = Schema.Struct({
  id: RunAttemptId,
  // Provider-thread rows can be reused after recovery; retain the native input destination.
  nativeThreadId: Schema.optional(Schema.String),
  runId: RunId,
  attemptOrdinal: PositiveInt,
  rootNodeId: NodeId,
  providerInstanceId: ProviderInstanceId,
  providerThreadId: ProviderThreadId,
  providerTurnId: Schema.NullOr(ProviderTurnId),
  reason: Schema.Literals(["initial", "retry", "provider_recovery"]),
  status: Schema.Literals([
    "pending",
    "running",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
    "superseded",
  ]),
  startedAt: Schema.NullOr(Schema.DateTimeUtc),
  completedAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type ExecutionRunAttempt = typeof ExecutionRunAttempt.Type;

export const ExecutionNode = Schema.Struct({
  id: NodeId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  parentNodeId: Schema.NullOr(NodeId),
  rootNodeId: NodeId,
  kind: Schema.Literals([
    "root_turn",
    "assistant_message",
    "reasoning",
    "plan",
    "todo_list",
    "tool_call",
    "approval_request",
    "user_input_request",
    "subagent",
    "hook",
    "system",
  ]),
  status: Schema.Literals([
    "idle",
    "pending",
    "running",
    "waiting",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
    "rolled_back",
  ]),
  countsForRun: Schema.Boolean,
  providerThreadId: Schema.NullOr(ProviderThreadId),
  providerTurnId: Schema.NullOr(ProviderTurnId),
  nativeItemRef: Schema.NullOr(ExecutionProviderRef),
  runtimeRequestId: Schema.NullOr(RuntimeRequestId),
  checkpointScopeId: Schema.NullOr(CheckpointScopeId),
  startedAt: Schema.NullOr(Schema.DateTimeUtc),
  completedAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type ExecutionNode = typeof ExecutionNode.Type;

export function isExecutionWorkActive(status: ExecutionNode["status"]): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

export const ExecutionProviderSession = Schema.Struct({
  id: ProviderSessionId,
  driver: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  status: Schema.Literals(["starting", "ready", "running", "waiting", "stopped", "error"]),
  cwd: TrimmedNonEmptyString,
  model: Schema.NullOr(TrimmedNonEmptyString),
  capabilities: ExecutionProviderCapabilities,
  extensionStatuses: Schema.optional(
    Schema.Array(
      Schema.Struct({
        key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
        text: TrimmedNonEmptyString.check(Schema.isMaxLength(4096)),
      }),
    ).check(Schema.isMaxLength(32)),
  ).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  lastError: Schema.NullOr(Schema.String),
});
export type ExecutionProviderSession = typeof ExecutionProviderSession.Type;

export const ExecutionProviderSessionDetached = Schema.Struct({
  providerSessionId: ProviderSessionId,
  detachedAt: Schema.DateTimeUtc,
  reason: Schema.optional(Schema.String),
});
export type ExecutionProviderSessionDetached = typeof ExecutionProviderSessionDetached.Type;

export const ExecutionProviderThreadNativeMetadata = Schema.Struct({
  cursorStoreCwd: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  title: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  updatedAt: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  itemIdentityVersion: Schema.optional(Schema.Literal(2)),
  forkHeadMessageId: Schema.optional(TrimmedNonEmptyString),
  claudeAttachmentBudget: Schema.optional(
    Schema.Struct({ bytesUsed: NonNegativeInt, pagesUsed: NonNegativeInt }),
  ),
});
export type ExecutionProviderThreadNativeMetadata =
  typeof ExecutionProviderThreadNativeMetadata.Type;

export const ExecutionProviderGoalStatus = Schema.Literals([
  "active",
  "paused",
  "blocked",
  "usage_limited",
  "budget_limited",
  "complete",
]);
export type ExecutionProviderGoalStatus = typeof ExecutionProviderGoalStatus.Type;

export const ExecutionProviderGoal = Schema.Struct({
  objective: TrimmedNonEmptyString,
  status: ExecutionProviderGoalStatus,
  tokensUsed: Schema.optional(NonNegativeInt),
  tokenBudget: Schema.optional(Schema.NullOr(NonNegativeInt)),
  timeUsedSeconds: Schema.optional(NonNegativeInt),
  checks: Schema.optional(NonNegativeInt),
  lastCheck: Schema.optional(Schema.String),
});
export type ExecutionProviderGoal = typeof ExecutionProviderGoal.Type;

export const ExecutionProviderThread = Schema.Struct({
  id: ProviderThreadId,
  driver: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  providerSessionId: Schema.NullOr(ProviderSessionId),
  appThreadId: Schema.NullOr(ThreadId),
  ownerNodeId: Schema.NullOr(NodeId),
  nativeThreadRef: Schema.NullOr(ExecutionProviderRef),
  nativeConversationHeadRef: Schema.NullOr(ExecutionProviderRef),
  status: Schema.Literals(["not_loaded", "idle", "active", "archived", "closed", "error"]),
  firstRunOrdinal: Schema.NullOr(PositiveInt),
  lastRunOrdinal: Schema.NullOr(PositiveInt),
  handoffIds: Schema.Array(ContextHandoffId),
  forkedFrom: Schema.NullOr(
    Schema.Struct({
      providerThreadId: ProviderThreadId,
      providerTurnId: Schema.optional(ProviderTurnId),
      checkpointId: Schema.optional(CheckpointId),
    }),
  ),
  pendingBackgroundTasks: Schema.optional(Schema.Array(ExecutionPendingBackgroundTask)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  contextUsage: Schema.optional(Schema.NullOr(ThreadTokenUsageSnapshot)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  nativeMetadata: Schema.optional(Schema.NullOr(ExecutionProviderThreadNativeMetadata)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  goal: Schema.optional(Schema.NullOr(ExecutionProviderGoal)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
});
export type ExecutionProviderThread = typeof ExecutionProviderThread.Type;

export const ExecutionHistoricalMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  runStatus: Schema.optional(Schema.String),
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  itemId: TurnItemId,
  providerThreadId: Schema.NullOr(ProviderThreadId),
  status: Schema.String,
  kind: Schema.String,
});
export type ExecutionHistoricalMessage = typeof ExecutionHistoricalMessage.Type;

export const ExecutionContextHandoff = Schema.Struct({
  id: ContextHandoffId,
  transferId: Schema.optional(Schema.NullOr(ContextTransferId)),
  threadId: ThreadId,
  targetRunId: RunId,
  fromProviderThreadIds: Schema.Array(ProviderThreadId),
  toProviderThreadId: ProviderThreadId,
  coveredRunOrdinals: Schema.Struct({
    from: PositiveInt,
    to: PositiveInt,
  }),
  strategy: Schema.Literals([
    "delta_since_target_last_seen",
    "fork_delta_summary",
    "full_thread_summary",
    "checkpoint_summary",
    "manual_context",
  ]),
  status: Schema.Literals(["pending", "ready", "failed", "superseded"]),
  summaryMessageId: Schema.NullOr(MessageId),
  summaryText: Schema.String,
  history: Schema.optional(
    Schema.Struct({
      messages: Schema.Array(ExecutionHistoricalMessage),
      coverage: Schema.String,
      omittedItems: NonNegativeInt,
      omittedItemIds: Schema.optional(Schema.Array(TurnItemId)),
    }),
  ),
  delivery: Schema.optional(
    Schema.Struct({
      nativeThreadId: Schema.String,
      status: Schema.Literals(["pending", "injected", "inline"]),
      itemIds: Schema.Array(TurnItemId),
      omittedItemIds: Schema.optional(Schema.Array(TurnItemId)),
    }),
  ),
  detailInTurnItem: Schema.optional(Schema.Literal(true)),
  createdByProviderInstanceId: Schema.NullOr(ProviderInstanceId),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
});
export type ExecutionContextHandoff = typeof ExecutionContextHandoff.Type;

export const ExecutionProviderTurn = Schema.Struct({
  id: ProviderTurnId,
  providerThreadId: ProviderThreadId,
  nodeId: NodeId,
  runAttemptId: Schema.NullOr(RunAttemptId),
  nativeTurnRef: Schema.NullOr(ExecutionProviderRef),
  /** The native session that held this turn, when a provider can move a thread between sessions. */
  nativeThreadRef: Schema.optional(ExecutionProviderRef),
  ordinal: PositiveInt,
  status: Schema.Literals([
    "pending",
    "running",
    "completed",
    "interrupted",
    "failed",
    "cancelled",
  ]),
  startedAt: Schema.NullOr(Schema.DateTimeUtc),
  completedAt: Schema.NullOr(Schema.DateTimeUtc),
  tokenUsage: Schema.optional(ExecutionProviderTurnTokenUsage),
  turnTokenUsage: Schema.optional(TurnTokenUsage),
  /** The model the provider reported running this turn's root agent, which can differ from the requested one. */
  model: Schema.optional(TrimmedNonEmptyString),
  /** True when the provider dropped this turn's request before persisting it to native history. */
  promptDropped: Schema.optional(Schema.Literal(true)),
});
export type ExecutionProviderTurn = typeof ExecutionProviderTurn.Type;

export function isDeliveredProviderTurn(
  turn: Pick<ExecutionProviderTurn, "promptDropped">,
): boolean {
  return turn.promptDropped !== true;
}

/** Codex goals can span multiple native turns within one attempt. */
export function latestProviderTurnForAttempt<
  Turn extends Pick<ExecutionProviderTurn, "runAttemptId" | "ordinal">,
>(
  providerTurns: ReadonlyArray<Turn>,
  attemptId: RunAttemptId | null | undefined,
): Turn | undefined {
  let latest: Turn | undefined;
  for (const turn of providerTurns) {
    if (attemptId == null || turn.runAttemptId !== attemptId) continue;
    if (latest === undefined || turn.ordinal > latest.ordinal) latest = turn;
  }
  return latest;
}

/** A queued provider thread reserves a seat for the next run; it does not own the thread yet. */
export function isQueuedProviderThreadPlaceholder(
  providerThread: Pick<
    ExecutionProviderThread,
    "status" | "firstRunOrdinal" | "nativeThreadRef" | "providerSessionId"
  >,
): boolean {
  return (
    providerThread.status === "not_loaded" &&
    providerThread.firstRunOrdinal === null &&
    providerThread.nativeThreadRef === null &&
    providerThread.providerSessionId === null
  );
}

export const RuntimeRequestAnswerActor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
]);
export type RuntimeRequestAnswerActor = typeof RuntimeRequestAnswerActor.Type;

export const ExecutionRuntimeRequest = Schema.Struct({
  id: RuntimeRequestId,
  nodeId: NodeId,
  providerTurnId: Schema.NullOr(ProviderTurnId),
  nativeRequestRef: Schema.NullOr(ExecutionProviderRef),
  kind: Schema.Union([
    ProviderRequestKind,
    Schema.Literals(["dynamic_tool_call", "user_input", "auth_refresh"]),
  ]),
  status: Schema.Literals(["pending", "resolved", "expired", "cancelled"]),
  responseCapability: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("live"),
      providerSessionId: ProviderSessionId,
      supportsFeedback: Schema.optional(Schema.Boolean),
    }),
    Schema.Struct({ type: Schema.Literal("message") }),
    Schema.Struct({ type: Schema.Literal("not_resumable"), reason: Schema.String }),
  ]),
  createdAt: Schema.DateTimeUtc,
  resolvedAt: Schema.NullOr(Schema.DateTimeUtc),
  decision: Schema.optional(ProviderApprovalDecision),
  feedback: Schema.optional(Schema.String),
  answers: Schema.optional(ProviderUserInputAnswers),
  answeredBy: Schema.optional(Schema.NullOr(RuntimeRequestAnswerActor)),
  escalatedToUserAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  escalatedByBotId: Schema.optional(Schema.NullOr(BotId)),
  escalationReason: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type ExecutionRuntimeRequest = typeof ExecutionRuntimeRequest.Type;

export const ExecutionProviderFailureClass = Schema.Literals([
  "usage_limit",
  "provider_error",
  "transport_error",
  "permission_error",
  "validation_error",
  "unknown",
]);
export type ExecutionProviderFailureClass = typeof ExecutionProviderFailureClass.Type;

const ExecutionProviderFailureMessage = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));
const ExecutionProviderFailureCode = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

/** Producers must redact credentials before construction. */
export const ExecutionProviderFailure = Schema.Struct({
  class: ExecutionProviderFailureClass,
  message: ExecutionProviderFailureMessage,
  code: Schema.NullOr(ExecutionProviderFailureCode),
  retryable: Schema.NullOr(Schema.Boolean),
  resetAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type ExecutionProviderFailure = typeof ExecutionProviderFailure.Type;

export const ExecutionProviderRetry = Schema.Struct({
  attempt: PositiveInt,
  maxAttempts: Schema.NullOr(PositiveInt),
  retryDelayMs: Schema.NullOr(NonNegativeInt),
});
export type ExecutionProviderRetry = typeof ExecutionProviderRetry.Type;

export const ExecutionUserMessageInputIntent = Schema.Literals([
  "turn_start",
  "queued_turn",
  "steer",
  "promoted_queued_to_steer",
]);
export type ExecutionUserMessageInputIntent = typeof ExecutionUserMessageInputIntent.Type;

/** A same-harness model or effort change that took effect with this message. */
export const ExecutionModelSwitch = Schema.Struct({
  from: ModelSelection,
  to: ModelSelection,
});
export type ExecutionModelSwitch = typeof ExecutionModelSwitch.Type;
