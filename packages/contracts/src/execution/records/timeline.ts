import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { BindingId } from "../../protocol/identity/ids.ts";

import { AuthMcpClientAccess } from "../../access/session/auth.ts";
import {
  CheckpointId,
  CheckpointScopeId,
  ContextHandoffId,
  EnvironmentId,
  ForwardCompatibleUnionArray,
  hasUnknownUnionTag,
  isUnknownUnionMember,
  MessageId,
  NodeId,
  NonNegativeInt,
  PlanId,
  PositiveInt,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import { ChatAttachment } from "../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/attachment/composerContext.ts";
import { ModelSelection } from "../provider/modelSelection.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
} from "../../protocol/identity/providerInstance.ts";
import {
  ProviderApprovalFullAccessOverride,
  ProviderApprovalOption,
  ProviderRequestKind,
  UserInputAttachmentAnswerPayload,
} from "../provider/providerPolicy.ts";
import {
  ToolActivityIcon,
  ToolActivitySource,
  ToolActivitySurface,
} from "../provider/providerRuntime.ts";
import { ExecutionRemoteTaskChild } from "./delegation.ts";
import {
  DedupedBodyMarker,
  ExecutionCreationFields,
  ExecutionIdleCompaction,
  ExecutionLinkedSender,
  ExecutionNotification,
  ExecutionProviderRef,
} from "./primitives.ts";
import {
  ExecutionModelSwitch,
  ExecutionProviderFailure,
  ExecutionProviderRetry,
  ExecutionRun,
  ExecutionUserMessageInputIntent,
} from "./runs.ts";
import {
  ExecutionCheckpointFileSummary,
  ExecutionCheckpointFileTotals,
  ExecutionConversationMessage,
  ExecutionPlanStep,
  ExecutionUserInputQuestion,
} from "./threads.ts";

export const ExecutionTurnItemStatus = Schema.Literals([
  "idle",
  "pending",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type ExecutionTurnItemStatus = typeof ExecutionTurnItemStatus.Type;

export const ExecutionFileChangeDetail = Schema.Struct({
  operation: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  oldPath: Schema.optional(TrimmedNonEmptyString),
  fileType: Schema.optional(TrimmedNonEmptyString),
  mimeType: Schema.optional(TrimmedNonEmptyString),
});
export type ExecutionFileChangeDetail = typeof ExecutionFileChangeDetail.Type;

/** Notices without a level predate it and are warnings. */
const ExecutionSystemNoticeLevel = Schema.Literals(["info", "warning", "error"]);
const systemNoticeFields = {
  type: Schema.Literal("system_notice"),
  message: Schema.String,
  level: Schema.optional(ExecutionSystemNoticeLevel),
  /** The notice title is the source branch title recorded when the conclusion was brought back. */
  forkConclusion: Schema.optionalKey(Schema.Literal(true)),
  forkBringBackId: Schema.optionalKey(TrimmedNonEmptyString),
};

const AssistantMessagePhase = Schema.Literals(["commentary", "partial_answer", "final_answer"]);

const ExecutionTurnItemBaseFields = {
  /** Wire-only cursor for collapsed work; persisted items keep their complete history. */
  deferredWork: Schema.optionalKey(
    Schema.Struct({
      cursor: TrimmedNonEmptyString,
      itemCount: PositiveInt,
      lastOrdinal: NonNegativeInt,
    }),
  ),
  toolNonExecutionKind: Schema.optional(Schema.String),
  toolSurface: Schema.optional(ToolActivitySurface),
  toolIcon: Schema.optional(ToolActivityIcon),
  toolSource: Schema.optional(ToolActivitySource),
  id: TurnItemId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  nodeId: Schema.NullOr(NodeId),
  providerThreadId: Schema.NullOr(ProviderThreadId),
  providerTurnId: Schema.NullOr(ProviderTurnId),
  nativeItemRef: Schema.NullOr(ExecutionProviderRef),
  parentItemId: Schema.NullOr(TurnItemId),
  ordinal: NonNegativeInt,
  status: ExecutionTurnItemStatus,
  title: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.DateTimeUtc),
  completedAt: Schema.NullOr(Schema.DateTimeUtc),
  updatedAt: Schema.DateTimeUtc,
} as const;

export const ExecutionFileSearchResult = Schema.Struct({
  fileName: TrimmedNonEmptyString,
  line: Schema.optional(PositiveInt),
  column: Schema.optional(PositiveInt),
  preview: Schema.optional(Schema.String),
});
export type ExecutionFileSearchResult = typeof ExecutionFileSearchResult.Type;

export const ExecutionWebSearchResult = Schema.Struct({
  title: Schema.optional(Schema.String),
  url: Schema.optional(TrimmedNonEmptyString),
  snippet: Schema.optional(Schema.String),
});
export type ExecutionWebSearchResult = typeof ExecutionWebSearchResult.Type;

export const ExecutionSecretRequestStatus = Schema.Literals([
  "pending",
  "saved",
  "declined",
  "cancelled",
]);
export type ExecutionSecretRequestStatus = typeof ExecutionSecretRequestStatus.Type;

/** `file`: the value goes to an owner-only file the agent's shell commands can read. */
export const ExecutionSecretRequestDelivery = Schema.Literal("file");

/** One input of a multi-value card. `secret: false` shows what the user types, such as an email. */
export const ExecutionSecretRequestField = Schema.Struct({
  name: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  placeholder: Schema.optional(Schema.String),
  secret: Schema.optional(Schema.Boolean),
});
export type ExecutionSecretRequestField = typeof ExecutionSecretRequestField.Type;

const ExecutionSecretRequestFields = {
  type: Schema.Literal("secret_request"),
  label: TrimmedNonEmptyString,
  reason: Schema.String,
  url: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  delivery: Schema.optional(ExecutionSecretRequestDelivery),
  fields: Schema.optional(Schema.Array(ExecutionSecretRequestField)),
  secretStatus: ExecutionSecretRequestStatus,
} as const;

export const ExecutionLinkRequestStatus = Schema.Literals([
  "pending",
  "linked",
  "declined",
  "cancelled",
  "failed",
]);
export type ExecutionLinkRequestStatus = typeof ExecutionLinkRequestStatus.Type;

/**
 * An agent asked the user to link another environment. The user picks the
 * access; the pairing code never passes through orchestration, so the item
 * carries only what was asked and how it ended.
 */
const ExecutionLinkRequestFields = {
  type: Schema.Literal("link_request"),
  /** The address the agent named, if it named one. */
  url: Schema.optional(TrimmedNonEmptyString),
  reason: Schema.String,
  /**
   * The environment the agent named. Without it or `url` the user picks the
   * machine in the card. Beside a `url`, this and `label` are what answered
   * there on an older server: unauthenticated, so clients ignore both.
   */
  environmentId: Schema.optional(EnvironmentId),
  label: Schema.optional(Schema.String),
  /** A phrase from the user's words, such as "vps", that preselects a machine. */
  hint: Schema.optional(Schema.String),
  /** The access the agent suggested; the user's choice is final. */
  requestedAccess: Schema.optional(AuthMcpClientAccess),
  linkStatus: ExecutionLinkRequestStatus,
  linkedEnvironmentId: Schema.optional(EnvironmentId),
  linkedLabel: Schema.optional(Schema.String),
  linkedAccess: Schema.optional(AuthMcpClientAccess),
  failure: Schema.optional(Schema.String),
} as const;

// Admission to the native queue does not establish consumption.
const steerReceipt = Schema.optional(
  Schema.Literals(["queued", "handled", "consumed", "unknown", "cleared"]),
);

export const ExecutionTurnItem = Schema.Union([
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("notification"),
    ...ExecutionNotification.fields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    ...ExecutionCreationFields,
    type: Schema.Literal("user_message"),
    contextTransferStoppedTo: Schema.optionalKey(BindingId),
    messageId: MessageId,
    senderThreadId: Schema.optional(ThreadId),
    linkedSender: Schema.optional(ExecutionLinkedSender),
    idleCompaction: Schema.optional(ExecutionIdleCompaction),
    workflowScript: ExecutionConversationMessage.fields.workflowScript,
    freshContext: ExecutionRun.fields.freshContext,
    inputIntent: ExecutionUserMessageInputIntent,
    steerReceipt,
    text: Schema.String,
    /** Same as the text of message `messageId`. */
    textOmitted: DedupedBodyMarker,
    context: Schema.optional(OrchestrationMessageContext),
    attachments: Schema.Array(ChatAttachment),
    modelSwitch: Schema.optional(ExecutionModelSwitch),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("assistant_message"),
    phase: Schema.optional(AssistantMessagePhase),
    messageId: MessageId,
    text: Schema.String,
    textOmitted: DedupedBodyMarker,
    attachments: Schema.optional(Schema.Array(ChatAttachment)),
    streaming: Schema.Boolean,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("reasoning"),
    text: Schema.String,
    streaming: Schema.Boolean,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("proposed_plan"),
    planId: PlanId,
    markdown: Schema.String,
    streaming: Schema.Boolean,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("todo_list"),
    planId: PlanId,
    steps: Schema.Array(ExecutionPlanStep),
    explanation: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("user_input_request"),
    requestId: RuntimeRequestId,
    questions: Schema.Array(ExecutionUserInputQuestion),
    questionAnswer: Schema.optional(UserInputAttachmentAnswerPayload),
    responseMode: Schema.optional(Schema.Literal("message")),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("file_change"),
    fileName: TrimmedNonEmptyString,
    additions: Schema.optional(NonNegativeInt),
    deletions: Schema.optional(NonNegativeInt),
    diffStr: Schema.optional(Schema.String),
    oldStr: Schema.optional(Schema.String),
    newStr: Schema.optional(Schema.String),
    changes: Schema.optional(Schema.Array(ExecutionFileChangeDetail)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("command_execution"),
    executionLocation: ExecutionRun.fields.executionLocation,
    input: Schema.String,
    output: Schema.optional(Schema.String),
    /** Set on the wire when output was withheld; fetch it with getTurnItem. */
    outputOmitted: Schema.optional(Schema.Boolean),
    outputIndicatesFailure: Schema.optional(Schema.Boolean),
    exitCode: Schema.optional(Schema.Int),
    /** Set when the command is a monitor, so background work lists it as a monitor. */
    monitor: Schema.optional(Schema.Boolean),
    /** The provider wakes the agent when this command finishes after its turn. */
    completionWake: Schema.optional(Schema.Literal("always")),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("file_search"),
    pattern: Schema.optional(Schema.String),
    results: Schema.optional(Schema.Array(ExecutionFileSearchResult)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("web_search"),
    patterns: Schema.optional(Schema.Array(Schema.String)),
    results: Schema.optional(Schema.Array(ExecutionWebSearchResult)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("approval_request"),
    requestId: RuntimeRequestId,
    requestKind: ProviderRequestKind,
    prompt: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
    fullAccessOverride: Schema.optional(ProviderApprovalFullAccessOverride),
    appName: Schema.optional(Schema.String),
    options: Schema.optional(Schema.Array(ProviderApprovalOption)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("checkpoint"),
    checkpointId: CheckpointId,
    scopeId: CheckpointScopeId,
    files: Schema.Array(ExecutionCheckpointFileSummary),
    filesTotal: Schema.optionalKey(ExecutionCheckpointFileTotals),
    /** Same as the files of checkpoint `checkpointId`. */
    filesOmitted: DedupedBodyMarker,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("run_interrupt_request"),
    message: Schema.String,
    /** Set when the provider did not confirm the stop in time. */
    unresponsiveAt: Schema.optionalKey(Schema.DateTimeUtc),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("run_interrupt_result"),
    message: Schema.String,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    ...systemNoticeFields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("error"),
    failure: ExecutionProviderFailure,
    retry: Schema.optional(ExecutionProviderRetry),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("compaction"),
    driver: Schema.NullOr(ProviderDriverKind),
    summary: Schema.optional(Schema.String),
    beforeTokenCount: Schema.optional(NonNegativeInt),
    afterTokenCount: Schema.optional(NonNegativeInt),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("handoff"),
    contextHandoffId: ContextHandoffId,
    fromProviderThreadIds: Schema.Array(ProviderThreadId),
    toProviderThreadId: ProviderThreadId,
    fromProviderInstanceIds: Schema.Array(ProviderInstanceId),
    toProviderInstanceId: ProviderInstanceId,
    fromModelSelections: Schema.optional(Schema.Array(ModelSelection)),
    toModel: Schema.optional(Schema.String),
    strategy: Schema.Literals([
      "delta_since_target_last_seen",
      "fork_delta_summary",
      "full_thread_summary",
      "checkpoint_summary",
      "manual_context",
    ]),
    summary: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("fork"),
    source: Schema.Union([
      Schema.Struct({ type: Schema.Literal("run"), threadId: ThreadId, runId: RunId }),
      Schema.Struct({ type: Schema.Literal("node"), nodeId: NodeId }),
      Schema.Struct({
        type: Schema.Literal("provider_thread"),
        providerThreadId: ProviderThreadId,
        providerTurnId: Schema.optional(ProviderTurnId),
      }),
    ]),
    targetThreadId: ThreadId,
    providerThreadId: Schema.optional(ProviderThreadId),
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("thread_created"),
    targetThreadId: ThreadId,
    targetRunId: Schema.NullOr(RunId),
    targetProviderInstanceId: ProviderInstanceId,
    targetModel: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    ...ExecutionSecretRequestFields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    ...ExecutionLinkRequestFields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("subagent"),
    subagentId: NodeId,
    origin: Schema.Literal("app_owned"),
    driver: ProviderDriverKind,
    providerInstanceId: ProviderInstanceId,
    childThreadId: Schema.NullOr(ThreadId),
    remoteChild: Schema.optional(ExecutionRemoteTaskChild),
    prompt: Schema.String,
    progress: Schema.optional(Schema.String),
    result: Schema.NullOr(Schema.String),
    /** Same as the prompt and result of subagent `subagentId`. */
    promptOmitted: DedupedBodyMarker,
    resultOmitted: DedupedBodyMarker,
  }),
  Schema.Struct({
    ...ExecutionTurnItemBaseFields,
    type: Schema.Literal("dynamic_tool"),
    toolName: Schema.NullOr(TrimmedNonEmptyString),
    viewedImagePath: Schema.optional(TrimmedNonEmptyString),
    input: Schema.Unknown,
    output: Schema.optional(Schema.Unknown),
    /** Set on the wire when output was withheld; fetch it with getTurnItem. */
    outputOmitted: Schema.optional(Schema.Boolean),
  }),
]);
export type ExecutionTurnItem = typeof ExecutionTurnItem.Type;

export const isUnknownTurnItem = hasUnknownUnionTag(ExecutionTurnItem.members, "type");

export const turnItemArray = <
  Members extends ReadonlyArray<Schema.Top & { readonly fields: object }>,
>(
  union: Schema.Union<Members>,
) => ForwardCompatibleUnionArray(union.members, "type");

export const projectedTurnItemArray = <Row extends Schema.Top, Item extends Schema.Top>(
  row: Row,
  rowWithUnknownItem: Item,
) =>
  Schema.Array(rowWithUnknownItem).pipe(
    Schema.decodeTo(
      Schema.Array(Schema.toType(row)),
      SchemaTransformation.transform<ReadonlyArray<Row["Type"]>, ReadonlyArray<Item["Type"]>>({
        decode: (rows) =>
          rows.filter(
            (projected) => !isUnknownUnionMember((projected as { readonly item: unknown }).item),
          ) as ReadonlyArray<Row["Type"]>,
        encode: (rows) => rows,
      }),
    ),
  );

export const ExecutionProjectedTurnItem = Schema.Struct({
  position: NonNegativeInt,
  visibility: Schema.Literals(["local", "inherited", "synthetic"]),
  sourceThreadId: ThreadId,
  sourceItemId: TurnItemId,
  item: ExecutionTurnItem,
});
export type ExecutionProjectedTurnItem = typeof ExecutionProjectedTurnItem.Type;

const ExecutionTurnItemJsonBaseFields = {
  ...ExecutionTurnItemBaseFields,
  startedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  completedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  updatedAt: Schema.DateTimeUtcFromString,
} as const;

export const ExecutionTurnItemJson = Schema.Union([
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("notification"),
    ...ExecutionNotification.fields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    ...ExecutionCreationFields,
    type: Schema.Literal("user_message"),
    contextTransferStoppedTo: Schema.optionalKey(BindingId),
    messageId: MessageId,
    senderThreadId: Schema.optional(ThreadId),
    linkedSender: Schema.optional(ExecutionLinkedSender),
    idleCompaction: Schema.optional(ExecutionIdleCompaction),
    workflowScript: ExecutionConversationMessage.fields.workflowScript,
    freshContext: ExecutionRun.fields.freshContext,
    inputIntent: ExecutionUserMessageInputIntent,
    steerReceipt,
    text: Schema.String,
    context: Schema.optional(OrchestrationMessageContext),
    attachments: Schema.Array(ChatAttachment),
    modelSwitch: Schema.optional(ExecutionModelSwitch),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("assistant_message"),
    phase: Schema.optional(AssistantMessagePhase),
    messageId: MessageId,
    text: Schema.String,
    attachments: Schema.optional(Schema.Array(ChatAttachment)),
    streaming: Schema.Boolean,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("reasoning"),
    text: Schema.String,
    streaming: Schema.Boolean,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("proposed_plan"),
    planId: PlanId,
    markdown: Schema.String,
    streaming: Schema.Boolean,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("todo_list"),
    planId: PlanId,
    steps: Schema.Array(ExecutionPlanStep),
    explanation: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("user_input_request"),
    requestId: RuntimeRequestId,
    questions: Schema.Array(ExecutionUserInputQuestion),
    questionAnswer: Schema.optional(UserInputAttachmentAnswerPayload),
    responseMode: Schema.optional(Schema.Literal("message")),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("file_change"),
    fileName: TrimmedNonEmptyString,
    additions: Schema.optional(NonNegativeInt),
    deletions: Schema.optional(NonNegativeInt),
    diffStr: Schema.optional(Schema.String),
    oldStr: Schema.optional(Schema.String),
    newStr: Schema.optional(Schema.String),
    changes: Schema.optional(Schema.Array(ExecutionFileChangeDetail)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("command_execution"),
    executionLocation: ExecutionRun.fields.executionLocation,
    input: Schema.String,
    output: Schema.optional(Schema.String),
    /** Set on the wire when output was withheld; fetch it with getTurnItem. */
    outputOmitted: Schema.optional(Schema.Boolean),
    outputIndicatesFailure: Schema.optional(Schema.Boolean),
    exitCode: Schema.optional(Schema.Int),
    /** Set when the command is a monitor, so background work lists it as a monitor. */
    monitor: Schema.optional(Schema.Boolean),
    /** The provider wakes the agent when this command finishes after its turn. */
    completionWake: Schema.optional(Schema.Literal("always")),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("file_search"),
    pattern: Schema.optional(Schema.String),
    results: Schema.optional(Schema.Array(ExecutionFileSearchResult)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("web_search"),
    patterns: Schema.optional(Schema.Array(Schema.String)),
    results: Schema.optional(Schema.Array(ExecutionWebSearchResult)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("approval_request"),
    requestId: RuntimeRequestId,
    requestKind: ProviderRequestKind,
    prompt: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
    fullAccessOverride: Schema.optional(ProviderApprovalFullAccessOverride),
    appName: Schema.optional(Schema.String),
    options: Schema.optional(Schema.Array(ProviderApprovalOption)),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("checkpoint"),
    checkpointId: CheckpointId,
    scopeId: CheckpointScopeId,
    files: Schema.Array(ExecutionCheckpointFileSummary),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("run_interrupt_request"),
    message: Schema.String,
    unresponsiveAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("run_interrupt_result"),
    message: Schema.String,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    ...systemNoticeFields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("error"),
    failure: ExecutionProviderFailure,
    retry: Schema.optional(ExecutionProviderRetry),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("compaction"),
    driver: Schema.NullOr(ProviderDriverKind),
    summary: Schema.optional(Schema.String),
    beforeTokenCount: Schema.optional(NonNegativeInt),
    afterTokenCount: Schema.optional(NonNegativeInt),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("handoff"),
    contextHandoffId: ContextHandoffId,
    fromProviderThreadIds: Schema.Array(ProviderThreadId),
    toProviderThreadId: ProviderThreadId,
    fromProviderInstanceIds: Schema.Array(ProviderInstanceId),
    toProviderInstanceId: ProviderInstanceId,
    fromModelSelections: Schema.optional(Schema.Array(ModelSelection)),
    toModel: Schema.optional(Schema.String),
    strategy: Schema.Literals([
      "delta_since_target_last_seen",
      "fork_delta_summary",
      "full_thread_summary",
      "checkpoint_summary",
      "manual_context",
    ]),
    summary: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("fork"),
    source: Schema.Union([
      Schema.Struct({ type: Schema.Literal("run"), threadId: ThreadId, runId: RunId }),
      Schema.Struct({ type: Schema.Literal("node"), nodeId: NodeId }),
      Schema.Struct({
        type: Schema.Literal("provider_thread"),
        providerThreadId: ProviderThreadId,
        providerTurnId: Schema.optional(ProviderTurnId),
      }),
    ]),
    targetThreadId: ThreadId,
    providerThreadId: Schema.optional(ProviderThreadId),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("thread_created"),
    targetThreadId: ThreadId,
    targetRunId: Schema.NullOr(RunId),
    targetProviderInstanceId: ProviderInstanceId,
    targetModel: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    ...ExecutionSecretRequestFields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    ...ExecutionLinkRequestFields,
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("subagent"),
    subagentId: NodeId,
    origin: Schema.Literal("app_owned"),
    driver: ProviderDriverKind,
    providerInstanceId: ProviderInstanceId,
    childThreadId: Schema.NullOr(ThreadId),
    remoteChild: Schema.optional(ExecutionRemoteTaskChild),
    prompt: Schema.String,
    progress: Schema.optional(Schema.String),
    result: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    ...ExecutionTurnItemJsonBaseFields,
    type: Schema.Literal("dynamic_tool"),
    toolName: Schema.NullOr(TrimmedNonEmptyString),
    viewedImagePath: Schema.optional(TrimmedNonEmptyString),
    input: Schema.Unknown,
    output: Schema.optional(Schema.Unknown),
    /** Set on the wire when output was withheld; fetch it with getTurnItem. */
    outputOmitted: Schema.optional(Schema.Boolean),
  }),
]);
export type ExecutionTurnItemJson = typeof ExecutionTurnItemJson.Type;

export const ExecutionProjectedTurnItemJson = ExecutionProjectedTurnItem.mapFields((fields) => ({
  ...fields,
  item: ExecutionTurnItemJson,
}));
export type ExecutionProjectedTurnItemJson = typeof ExecutionProjectedTurnItemJson.Type;
