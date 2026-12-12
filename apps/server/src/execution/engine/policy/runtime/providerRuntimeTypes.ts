import {
  CheckpointId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type CommandId,
  type ProjectId,
  type Revision,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  ProviderApprovalDecision,
  ProviderInteractionMode,
  ProviderUserInputAnswers,
  RuntimeMode,
  type OrchestrationV2HistoricalMessage,
} from "@exodus/contracts/execution";
import { ChatAttachment } from "@exodus/contracts/content";
import type { CompactIdle } from "@exodus/provider-core/server/maintenanceCompaction";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

import type { ProviderAdapterV2Error } from "./providerRuntimeErrors.ts";
import type { ProviderAdapterV2Event } from "./providerRuntimeEvents.ts";

/** The folders of a multi-folder thread besides `cwd`. Single-folder threads omit it. */
export const ProviderAdapterV2RuntimeWorkspace = Schema.Struct({
  folders: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      path: Schema.String,
      isGitRepository: Schema.Boolean,
    }),
  ),
  /** Folder paths outside `cwd`. Runtimes grant them as writable roots where supported. */
  extraRoots: Schema.Array(Schema.String),
});
export type ProviderAdapterV2RuntimeWorkspace = typeof ProviderAdapterV2RuntimeWorkspace.Type;

export const ProviderAdapterV2RuntimePolicy = Schema.Struct({
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  cwd: Schema.NullOr(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  /**
   * The administrator's ceiling, when a managed policy sets one. `runtimeMode` is already under
   * it; runtimes use it to refuse native mode choices made beside Exodus's own.
   */
  maxRuntimeMode: Schema.optional(RuntimeMode),
  workspace: Schema.optional(ProviderAdapterV2RuntimeWorkspace),
});
export type ProviderAdapterV2RuntimePolicy = typeof ProviderAdapterV2RuntimePolicy.Type;

export const ProviderAdapterV2TurnMessage = Schema.Struct({
  messageId: MessageId,
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  createdBy: OrchestrationV2ConversationMessage.fields.createdBy,
  creationSource: OrchestrationV2ConversationMessage.fields.creationSource,
  scheduledTaskId: OrchestrationV2ConversationMessage.fields.scheduledTaskId,
  senderThreadId: OrchestrationV2ConversationMessage.fields.senderThreadId,
  linkedSender: OrchestrationV2ConversationMessage.fields.linkedSender,
});
export type ProviderAdapterV2TurnMessage = typeof ProviderAdapterV2TurnMessage.Type;

export const ProviderAdapterV2SessionStatus = Schema.Literals([
  "starting",
  "ready",
  "running",
  "waiting",
  "stopped",
  "error",
]);
export type ProviderAdapterV2SessionStatus = typeof ProviderAdapterV2SessionStatus.Type;

export interface ProtectedProviderExecution {
  readonly identity: ExecutionRunIdentity;
  readonly projectId: ProjectId | null;
  readonly allowedToolIds: readonly string[];
  readonly skills: ReadonlyArray<{ readonly name: string; readonly path: string }>;
}

export type LiveCommandOutputSink = (
  output: { readonly threadId: ThreadId; readonly itemId: TurnItemId; readonly chunk: string },
  isCurrentTurn: () => boolean,
) => Effect.Effect<void>;

export interface ProviderAdapterV2OpenSessionInput {
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  readonly execution?: ProtectedProviderExecution;
  readonly maintenanceOperationId?: string;
  /** Labs flag, read live: emit `prompt_suggestion.updated` after completed turns where supported. */
  readonly promptSuggestions?: Effect.Effect<boolean>;
  readonly onCommandOutput?: LiveCommandOutputSink;
  readonly resumeFromSession?: OrchestrationV2ProviderSession;
  readonly initialNativeThreadId?: string;
  readonly initialProviderItemIdentityVersion?: 2;
}

export interface ProviderAdapterV2EnsureThreadInput {
  readonly threadId: ThreadId;
  readonly title?: string;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  readonly providerSessionId?: ProviderSessionId;
  readonly existingProviderThread?: OrchestrationV2ProviderThread;
  readonly forceNewNativeThread?: boolean;
}

export interface ProviderAdapterV2AssembledContext {
  readonly assemblyId: string;
  readonly stablePrefix: string;
  readonly dynamicContext: string;
  readonly currentRequest: string;
}

export interface ProviderAdapterV2TurnInput {
  readonly appThread: OrchestrationV2AppThread;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly runOrdinal: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly providerTurnOrdinal: number;
  readonly restartContinuationOfRunId?: RunId;
  readonly resume?: true;
  readonly attemptId: RunAttemptId;
  readonly rootNodeId: NodeId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly message: ProviderAdapterV2TurnMessage;
  /** Leading characters of `message.text` that are inline handoff context, not the user's words. */
  readonly inlineContextLength?: number;
  readonly modelSelection: ModelSelection;
  readonly runtimePolicy: ProviderAdapterV2RuntimePolicy;
  /** Frozen Exodus stable prefix and dynamic materials for this turn, when assembled. */
  readonly assembledContext?: ProviderAdapterV2AssembledContext;
}

export type ProviderAdapterV2ResumeTurnInput = Omit<
  ProviderAdapterV2TurnInput,
  "message" | "resume"
> & {
  readonly messageId: MessageId;
};

export function resumeTurnInput(
  input: ProviderAdapterV2ResumeTurnInput,
): ProviderAdapterV2TurnInput {
  const { messageId, ...turn } = input;
  return {
    ...turn,
    resume: true,
    message: { messageId, text: "", attachments: [], createdBy: "user", creationSource: "server" },
  };
}

export interface ProviderAdapterV2SteerInput {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly message: ProviderAdapterV2TurnMessage;
  /** The selection sent with the message when it differs from the running turn's. */
  readonly modelSelection?: ModelSelection;
  readonly assembledContext?: ProviderAdapterV2AssembledContext;
}

export interface ProviderAdapterV2InterruptInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly requestRuntimeRestart?: boolean;
  readonly interruptCommandId?: CommandId;
}

export type ProviderAdapterV2SteerClear =
  | { readonly status: "cleared"; readonly unreadMessageIds: ReadonlyArray<MessageId> }
  | { readonly status: "unknown" };

export interface ProviderAdapterV2RuntimeRequestResponseInput {
  readonly requestId: RuntimeRequestId;
  readonly decision?: ProviderApprovalDecision;
  readonly feedback?: string;
  readonly answers?: ProviderUserInputAnswers;
}

export interface ProviderAdapterV2ThreadSnapshot {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  /** Ids in `messages` that hold the agent's reasoning, not its reply. */
  readonly reasoningMessageIds?: ReadonlyArray<OrchestrationV2ConversationMessage["id"]>;
  readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  readonly providerPayload?: unknown;
}

export interface ProviderAdapterV2ReadThreadSnapshotInput {
  readonly providerThread: OrchestrationV2ProviderThread;
}

export type ProviderAdapterV2RollbackTarget =
  | {
      readonly type: "thread_start";
      readonly checkpointId: CheckpointId;
      readonly appRunOrdinal: 0;
    }
  | {
      readonly type: "provider_turn";
      readonly checkpointId: CheckpointId;
      readonly appRunOrdinal: number;
      readonly providerTurn: OrchestrationV2ProviderTurn;
      readonly message?: Pick<OrchestrationV2ConversationMessage, "role" | "text" | "attachments">;
    };

export interface ProviderAdapterV2RollbackThreadInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly target: ProviderAdapterV2RollbackTarget;
  readonly providerThreadTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
}

export interface ProviderAdapterV2ForkThreadInput {
  readonly sourceProviderThread: OrchestrationV2ProviderThread;
  readonly sourceProviderTurns?: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly providerTurnId?: ProviderTurnId;
  readonly targetThreadId: ThreadId;
  readonly targetProviderThreadId: OrchestrationV2ProviderThread["id"];
  readonly ownerNodeId?: NodeId;
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
  readonly strictNativeFork?: boolean;
}

export interface ProviderAdapterV2EventSubscription {
  readonly events: Stream.Stream<ProviderAdapterV2Event, ProviderAdapterV2Error>;
  readonly close: Effect.Effect<void>;
}

export interface ProviderAdapterV2HistoricalContext {
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  readonly context: string;
}

export type ProviderAdapterV2SubagentOutcome = {
  readonly status: "completed" | "failed" | "cancelled";
  readonly completedAt: NonNullable<OrchestrationV2Subagent["completedAt"]>;
  readonly result: OrchestrationV2Subagent["result"];
};

export interface ProviderAdapterV2SessionRuntime {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly providerSessionId: ProviderSessionId;
  readonly providerSession: OrchestrationV2ProviderSession;
  readonly events: Stream.Stream<ProviderAdapterV2Event, ProviderAdapterV2Error>;
  /** Manager runtimes broadcast independent subscriptions; sessions may expose only one stream. */
  readonly subscribeEvents?: Effect.Effect<ProviderAdapterV2EventSubscription>;
  readonly hasPendingBackgroundWork?: Effect.Effect<boolean>;
  /** Root-subscription probe; replacement checks opt in to subagents owned by the live process. */
  readonly hasPendingBackgroundWorkForThread?: (
    providerThread: OrchestrationV2ProviderThread,
    options?: { readonly includeSubagents?: boolean },
  ) => Effect.Effect<boolean>;
  /** Process release clears the task roster and interrupts open tool calls when all work ends with it. */
  readonly backgroundTasksEndWithProcess?: true;
  readonly getModelContextWindow?: (
    modelSelection: ModelSelection,
    cwd?: string | null,
  ) => number | undefined;
  readonly canReuseContextUsage?: (previous: ModelSelection, next: ModelSelection) => boolean;
  /** Excludes turn-scoped options from native thread load matching. */
  readonly normalizeThreadLoadModelSelection?: (selection: ModelSelection) => ModelSelection;
  readonly ensureThread: (
    input: ProviderAdapterV2EnsureThreadInput,
  ) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
  readonly resumeThread: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly threadId?: ThreadId;
    readonly modelSelection?: ModelSelection;
    readonly runtimePolicy?: ProviderAdapterV2RuntimePolicy;
  }) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
  /** False means the native protocol explicitly does not support history injection. */
  readonly injectHistory?: (
    input: ProviderAdapterV2HistoricalContext & {
      readonly providerThread: OrchestrationV2ProviderThread;
    },
  ) => Effect.Effect<boolean, ProviderAdapterV2Error>;
  readonly startTurn: (
    input: ProviderAdapterV2TurnInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly observeExecution?: Effect.Effect<
    {
      readonly model: string;
      readonly effort: string;
      readonly skills: ReadonlyArray<{ readonly name: string; readonly path: string }>;
      readonly toolPolicyRevision?: Revision;
    },
    ProviderAdapterV2Error
  >;
  readonly resumeTurn?: (
    input: ProviderAdapterV2ResumeTurnInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly compactThread?: (
    input: ProviderAdapterV2TurnInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly compactIdle?: CompactIdle;
  readonly steerTurn: (
    input: ProviderAdapterV2SteerInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  /** Applies a thread's new selection to its running process when supported. */
  readonly applyModelSelection?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  /** Renames the provider's native session while its process is running. */
  readonly applyThreadTitle?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly title: string;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly stopTask?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskId: string;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  /** Updates tasks the agent will resume from. IDs absent from this thread come back unmatched. */
  readonly awaitBackgroundTasks?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly taskIds: ReadonlyArray<string>;
    readonly awaited: boolean;
  }) => Effect.Effect<{ readonly matched: ReadonlyArray<string> }, ProviderAdapterV2Error>;
  readonly interruptTurn: (
    input: ProviderAdapterV2InterruptInput,
  ) => Effect.Effect<void | ProviderAdapterV2SteerClear, ProviderAdapterV2Error>;
  readonly stopSubagent?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly nativeTaskId: string;
    /** A delayed Stop must not interrupt a task resumed after this request. */
    readonly requestedAt?: NonNullable<OrchestrationV2Subagent["startedAt"]>;
  }) => Effect.Effect<void | ProviderAdapterV2SubagentOutcome, ProviderAdapterV2Error>;
  readonly unloadThread?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    /** Also hide it from native clients where supported; resuming it must restore it. */
    readonly archive?: boolean;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly respondToRuntimeRequest: (
    input: ProviderAdapterV2RuntimeRequestResponseInput,
  ) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly readThreadSnapshot: (
    input: ProviderAdapterV2ReadThreadSnapshotInput,
  ) => Effect.Effect<ProviderAdapterV2ThreadSnapshot, ProviderAdapterV2Error>;
  readonly rollbackThread: (
    input: ProviderAdapterV2RollbackThreadInput,
  ) => Effect.Effect<ProviderAdapterV2ThreadSnapshot, ProviderAdapterV2Error>;
  readonly forkThread: (
    input: ProviderAdapterV2ForkThreadInput,
  ) => Effect.Effect<OrchestrationV2ProviderThread, ProviderAdapterV2Error>;
}

export type ProviderRuntimeSession = ProviderAdapterV2SessionRuntime;
