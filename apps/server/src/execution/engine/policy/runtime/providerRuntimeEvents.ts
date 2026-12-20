import {
  MessageId,
  NodeId,
  PositiveInt,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderRetry,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
  TurnTokenUsage,
} from "@exodus/contracts/execution";
import * as Schema from "effect/Schema";

const SettledOwner = {
  type: Schema.Literal("turn.settled"),
  driver: ProviderDriverKind,
  providerThreadId: ProviderThreadId,
  providerTurnId: ProviderTurnId,
  runOrdinal: PositiveInt,
  threadDisposition: Schema.Literals(["reusable", "broken"]),
  /** The request was dropped before native history persisted it. */
  promptDropped: Schema.optional(Schema.Literal(true)),
  retainedRuntimeRequestIds: Schema.optional(Schema.Array(RuntimeRequestId)),
};
const SettledSuccess = {
  outcome: Schema.Literals(["completed", "interrupted", "cancelled"]),
  failure: Schema.Null,
  reason: Schema.optional(Schema.String),
};
const SettledFailure = {
  outcome: Schema.Literal("failed"),
  failureItemOrdinal: PositiveInt,
  failure: OrchestrationV2ProviderFailure,
  retry: Schema.optional(OrchestrationV2ProviderRetry),
  retryStartedAt: Schema.optional(Schema.DateTimeUtc),
  /** Live child turns report their own settlements after root failure. */
  childTurnsContinue: Schema.optional(Schema.Literal(true)),
};
// Host failures and handoffs cannot invent a native history snapshot.
const NativeSettlement = {
  origin: Schema.Literal("native"),
  turnId: Schema.String,
  timestamp: Schema.DateTimeUtc,
  errorMessage: Schema.optional(Schema.String),
  nativeSessionId: Schema.optional(Schema.String),
  nativeEntryId: Schema.optional(Schema.String),
  retainedEntryIds: Schema.optional(Schema.Array(Schema.String)),
  assistantText: Schema.optional(Schema.String),
  stopReason: Schema.optional(Schema.String),
  activeModel: Schema.optional(Schema.String),
  tokenUsage: Schema.optional(TurnTokenUsage),
  contextUsage: Schema.optional(
    Schema.Struct({
      usedTokens: Schema.Number,
      maxTokens: Schema.optional(Schema.Number),
      autoCompactThreshold: Schema.optional(Schema.Number),
      promptCacheTtlMs: Schema.optional(Schema.Number),
      promptCacheExpiresAt: Schema.optional(Schema.String),
    }),
  ),
  providerThread: OrchestrationV2ProviderThread,
  providerTurn: OrchestrationV2ProviderTurn,
  failureItemOrdinal: PositiveInt,
};
const TurnSettled = Schema.Union([
  Schema.Struct({ ...SettledOwner, ...NativeSettlement, ...SettledSuccess }),
  Schema.Struct({ ...SettledOwner, ...NativeSettlement, ...SettledFailure }),
  Schema.Struct({ ...SettledOwner, origin: Schema.Literal("host"), ...SettledSuccess }),
  Schema.Struct({ ...SettledOwner, origin: Schema.Literal("host"), ...SettledFailure }),
]);

const RuntimeContentOwner = {
  startedAt: Schema.DateTimeUtc,
  text: Schema.String,
  driver: ProviderDriverKind,
  threadId: ThreadId,
  runId: RunId,
  rootNodeId: NodeId,
  providerThreadId: ProviderThreadId,
  providerTurnId: ProviderTurnId,
  contentIndex: Schema.Number,
  ordinal: PositiveInt,
  kind: Schema.Literals(["text", "reasoning"]),
  timestamp: Schema.DateTimeUtc,
};

const RuntimeToolOwner = {
  driver: ProviderDriverKind,
  threadId: ThreadId,
  runId: RunId,
  rootNodeId: NodeId,
  providerThreadId: ProviderThreadId,
  providerTurnId: ProviderTurnId,
  turnId: Schema.String,
  itemId: TurnItemId,
  nodeId: NodeId,
  parentItemId: Schema.NullOr(TurnItemId),
  parentToolCallId: Schema.optional(Schema.String),
  ordinal: PositiveInt,
  toolCallId: Schema.String,
  toolName: Schema.String,
  args: Schema.Unknown,
  startedAt: Schema.DateTimeUtc,
  timestamp: Schema.DateTimeUtc,
  interrupted: Schema.Boolean,
};

const RuntimeCompactionOwner = {
  driver: ProviderDriverKind,
  threadId: ThreadId,
  runId: RunId,
  rootNodeId: NodeId,
  providerThreadId: ProviderThreadId,
  providerTurnId: ProviderTurnId,
  itemId: TurnItemId,
  nodeId: NodeId,
  nativeId: Schema.String,
  ordinal: PositiveInt,
  startedAt: Schema.DateTimeUtc,
  timestamp: Schema.DateTimeUtc,
  turnId: Schema.optional(Schema.String),
  reason: Schema.Literals(["manual", "threshold", "overflow"]),
};

const RuntimeInteractionOwner = {
  driver: ProviderDriverKind,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  rootNodeId: NodeId,
  providerThreadId: Schema.NullOr(ProviderThreadId),
  providerTurnId: Schema.NullOr(ProviderTurnId),
  providerSessionId: ProviderSessionId,
  runtimeRequestId: RuntimeRequestId,
  itemId: Schema.NullOr(TurnItemId),
  nodeId: NodeId,
  ordinal: PositiveInt,
  request: Schema.Struct({
    type: Schema.Literal("interaction.requested"),
    requestId: Schema.String,
    turnId: Schema.optional(Schema.String),
    timestamp: Schema.DateTimeUtc,
    kind: Schema.Literals(["select", "confirm", "input", "editor", "ask_user", "status_notice"]),
    title: Schema.String,
    message: Schema.optional(Schema.String),
    placeholder: Schema.optional(Schema.String),
    prefill: Schema.optional(Schema.String),
    options: Schema.optional(Schema.Array(Schema.String)),
    approvalKind: Schema.optional(Schema.Literals(["command", "file-change"])),
    approvalScopeKey: Schema.optional(Schema.String),
    severity: Schema.optional(Schema.Literals(["info", "warning", "error"])),
    statusKey: Schema.optional(Schema.String),
    statusText: Schema.optional(Schema.String),
    expiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
    requiresResponse: Schema.Boolean,
    askUserQuestions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          id: Schema.String,
          header: Schema.String,
          question: Schema.String,
          initialAnswer: Schema.optional(Schema.String),
          options: Schema.Array(
            Schema.Struct({
              label: Schema.String,
              description: Schema.String,
              value: Schema.String,
            }),
          ),
        }),
      ),
    ),
  }),
};

export const ProviderAdapterV2Event = Schema.Union([
  Schema.Struct({ ...RuntimeCompactionOwner, type: Schema.Literal("compaction.started") }),
  Schema.Struct({
    ...RuntimeCompactionOwner,
    type: Schema.Literal("compaction.completed"),
    aborted: Schema.Boolean,
    willRetry: Schema.Boolean,
    summary: Schema.optional(Schema.String),
    tokensBefore: Schema.optional(Schema.Number),
    tokensAfter: Schema.optional(Schema.Number),
    firstKeptEntryId: Schema.optional(Schema.NullOr(Schema.String)),
    contextUsage: Schema.optional(
      Schema.Struct({
        usedTokens: Schema.Number,
        timestamp: Schema.DateTimeUtc,
      }),
    ),
    errorMessage: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...RuntimeInteractionOwner,
    type: Schema.Literal("interaction.requested"),
    timestamp: Schema.DateTimeUtc,
  }),
  Schema.Struct({
    ...RuntimeInteractionOwner,
    type: Schema.Literal("interaction.resolved"),
    timestamp: Schema.DateTimeUtc,
    origin: Schema.Literals(["response", "runtime"]),
    status: Schema.Literals(["responded", "cancelled", "expired"]),
  }),
  Schema.Struct({ ...RuntimeToolOwner, type: Schema.Literal("tool.started") }),
  Schema.Struct({
    ...RuntimeToolOwner,
    type: Schema.Literal("tool.completed"),
    isError: Schema.Boolean,
    outputText: Schema.optional(Schema.String),
    structuredOutput: Schema.optional(Schema.Unknown),
    details: Schema.optional(Schema.Unknown),
  }),
  TurnSettled,
  Schema.Struct({
    ...RuntimeContentOwner,
    type: Schema.Literal("content.delta"),
    delta: Schema.String,
  }),
  Schema.Struct({
    ...RuntimeContentOwner,
    type: Schema.Literal("content.completed"),
  }),
  // Run-owned cumulative delivery; compatibility rows are materialized only at commit.
  Schema.Struct({
    ...RuntimeContentOwner,
    type: Schema.Literal("content.snapshot"),
    streaming: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("app_thread.created"),
    driver: ProviderDriverKind,
    appThread: OrchestrationV2AppThread,
    createOnly: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("provider_session.updated"),
    driver: ProviderDriverKind,
    providerSession: OrchestrationV2ProviderSession,
  }),
  Schema.Struct({
    type: Schema.Literal("provider_thread.updated"),
    driver: ProviderDriverKind,
    providerThread: OrchestrationV2ProviderThread,
    /** Work remaining at this point in the event stream, including native continuations. */
    pendingBackgroundWork: Schema.optional(Schema.Boolean),
    /** Persist idle background snapshots before a run subscriber exists. */
    sessionScoped: Schema.optional(Schema.Boolean),
    retainedNativeTurnIds: Schema.optional(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("provider_turn.updated"),
    driver: ProviderDriverKind,
    threadId: Schema.optional(ThreadId),
    providerTurn: OrchestrationV2ProviderTurn,
    /** Questions kept open after this turn ends; the rest of the turn's are dismissed. */
    retainedRuntimeRequestIds: Schema.optional(Schema.Array(RuntimeRequestId)),
  }),
  Schema.Struct({
    type: Schema.Literal("node.updated"),
    driver: ProviderDriverKind,
    node: OrchestrationV2ExecutionNode,
  }),
  Schema.Struct({
    type: Schema.Literal("subagent.updated"),
    driver: ProviderDriverKind,
    subagent: OrchestrationV2Subagent,
  }),
  Schema.Struct({
    type: Schema.Literal("message.updated"),
    driver: ProviderDriverKind,
    message: OrchestrationV2ConversationMessage,
  }),
  Schema.Struct({
    type: Schema.Literal("turn_item.updated"),
    driver: ProviderDriverKind,
    turnItem: OrchestrationV2TurnItem,
    /** Persist recovered activity independently of a run subscription. */
    sessionScoped: Schema.optional(Schema.Boolean),
  }),
  /** A steer queued stays `pending` until the agent reads it; `cancelled` if dropped unread. */
  Schema.Struct({
    type: Schema.Literal("steer.updated"),
    driver: ProviderDriverKind,
    threadId: ThreadId,
    runId: RunId,
    messageId: MessageId,
    status: Schema.Literals(["pending", "completed", "cancelled"]),
  }),
]);
export type ProviderAdapterV2Event = typeof ProviderAdapterV2Event.Type;
