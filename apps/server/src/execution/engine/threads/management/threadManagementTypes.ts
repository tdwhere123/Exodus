import type {
  OrchestrationV2ForceStopThreadError,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ForceStopThreadInput,
  OrchestrationV2ForceStopThreadResult,
  ModelSelection,
  OrchestrationV2Actor,
  OrchestrationV2Command,
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ServerCommand,
  OrchestrationV2ConversationMessage,
  OrchestrationV2CreationSource,
  OrchestrationV2LinkedSender,
  OrchestrationV2Run,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadTranscript,
  OrchestrationV2TurnItem,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import type {
  ActiveThreadListEntry,
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
  ShellSnapshotOptions,
} from "../../projection/ProjectionStore.ts";
import type { ChatAttachment } from "@exodus/contracts/content";
import {
  type CommandId,
  MessageId,
  type NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ScheduledTaskId,
  type TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { backgroundWorkHoldsCompletion } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import type * as Orchestrator from "../../commands/router/Orchestrator.ts";
import type * as ServerEnvironment from "../../../../host/connection/endpoints/ServerEnvironment.ts";
export type ThreadManagementSendMode = "auto" | "queue" | "steer" | "restart";

export interface ThreadManagementProvenance {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

export function withCreationProvenance(
  command: OrchestrationV2Command,
  provenance: ThreadManagementProvenance,
): OrchestrationV2Command {
  switch (command.type) {
    case "thread.create": {
      // Only the server stamps a link's origin or folds in a first message, so a client cannot.
      const {
        linkOrigin: _linkOrigin,
        delegatedFrom: _delegatedFrom,
        initialMessage: _initialMessage,
        workflowRun: _workflowRun,
        ...rest
      } = command;
      return { ...rest, ...provenance };
    }
    case "message.dispatch":
    case "thread.fork":
    case "thread.merge_back":
    case "delegated_task.request":
      return { ...command, ...provenance };
    default:
      return command;
  }
}

export type ThreadManagementTerminalRunStatus = Extract<
  OrchestrationV2Run["status"],
  "completed" | "failed" | "cancelled" | "interrupted" | "rolled_back"
>;

export interface ThreadManagementSendInput {
  readonly projectId: ProjectId;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly scheduledTaskId?: ScheduledTaskId;
  readonly senderThreadId?: ThreadId;
  readonly linkedSender?: OrchestrationV2LinkedSender;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly modelSelection?: ModelSelection;
  readonly mode: ThreadManagementSendMode;
  /** Start a new provider session; the orchestrator queues it instead of steering. */
  readonly freshContext?: boolean;
  /** Ask the run for a result as data matching this JSON Schema; it is queued, never steered. */
  readonly outputSchema?: Readonly<Record<string, Schema.Json>>;
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

export interface ThreadManagementSendResult {
  readonly dispatch: Orchestrator.OrchestratorV2DispatchResult;
  readonly projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "messages" | "turnItems"
  >;
  readonly message: OrchestrationV2ConversationMessage;
  readonly run: OrchestrationV2Run;
  readonly turnItem: Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> | null;
  readonly delivery: "started" | "queued" | "steered" | "restarted";
}

export interface ThreadManagementWaitInput {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly timeoutMs: number;
  /**
   * Also wait until the thread's own delegated work settles: an ended run
   * still owes the thread's answer while a child, a background task or a
   * completion delivery will wake it again, as a delegated task's result does.
   */
  readonly untilDelegatedWorkSettled?: boolean;
  /**
   * Also wait until the run has the result it was asked for. A turn may end without one while
   * its agent waits to be woken, and submit it from a later turn.
   */
  readonly untilOutput?: boolean;
}

export interface ThreadManagementWaitResult {
  readonly threadId: ThreadId;
  readonly run: OrchestrationV2Run | null;
  readonly timedOut: boolean;
  /** With `untilDelegatedWorkSettled`, once settled: the run with the thread's final answer. */
  readonly resultRun?: OrchestrationV2Run;
}

export interface ThreadManagementInterruptInput {
  readonly projectId: ProjectId;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly runId?: RunId;
  readonly reason?: string;
}

export type ThreadManagementInterruptResult =
  | {
      readonly type: "interrupt_requested";
      readonly run: OrchestrationV2Run;
      readonly dispatch: Orchestrator.OrchestratorV2DispatchResult;
    }
  | { readonly type: "no_active_run" }
  | {
      readonly type: "already_terminal";
      readonly run: OrchestrationV2Run & { readonly status: ThreadManagementTerminalRunStatus };
    };

export interface ThreadManagementListPageInput<E = never> {
  readonly projectId?: ProjectId | undefined;
  readonly includeSubagents: boolean;
  readonly statuses?: ReadonlyArray<OrchestrationV2ShellThreadStatus> | undefined;
  readonly titleContains?: string | undefined;
  readonly settled?: boolean | undefined;
  readonly snoozed?: boolean | undefined;
  readonly cursor: number;
  readonly limit: number;
  readonly nowMs: number;
  readonly includeInheritedItems: boolean;
  readonly isVisible: (
    thread: Pick<ActiveThreadListEntry, "id" | "projectId">,
  ) => Effect.Effect<boolean, E>;
}

export interface ThreadManagementListPage {
  readonly page: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly total: number;
  readonly cursor: number;
  readonly limit: number;
}

export interface ThreadManagementReadableThread {
  readonly shell: OrchestrationV2ThreadShell;
  readonly target: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "runs" | "runtimeRequests" | "providerTurns" | "contextTransfers"
  >;
  readonly runCount: number;
}

export interface ThreadManagementCreateSiblingInput {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly titleRenamed?: boolean;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly linkOrigin?: OrchestrationV2ThreadProjection["thread"]["linkOrigin"];
  readonly initialMessage?: {
    readonly senderThreadId: ThreadId;
    readonly messageId: MessageId;
    readonly text: string;
    readonly attachments: [];
  };
  readonly dispatchCommandId: CommandId;
  readonly recordCommandId: CommandId;
  readonly parentThreadId: ThreadId;
  readonly parentRunId: RunId;
  readonly parentNodeId: NodeId;
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
  readonly index: number;
}

export interface ThreadManagementCreateSiblingResult {
  readonly thread: OrchestrationV2ThreadProjection["thread"];
  readonly run: OrchestrationV2Run | undefined;
  readonly modelSelection: ModelSelection;
}

export interface ThreadManagementStopInput {
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly reason: string;
}

export interface ThreadManagementStopResult {
  readonly interruptedRunId: RunId | null;
}

export interface ThreadManagementDelegatedTaskView {
  readonly task: OrchestrationV2Subagent;
  readonly childThreadId: ThreadId | null;
  readonly childControls?: Pick<
    OrchestrationV2ThreadProjection,
    | "thread"
    | "runs"
    | "messages"
    | "contextTransfers"
    | "subagents"
    | "providerThreads"
    | "providerTurns"
    | "runtimeRequests"
    | "nodes"
  >;
  readonly resultRecords?: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">;
  readonly childRun?: OrchestrationV2Run | undefined;
  readonly taskResultRun?: OrchestrationV2Run | undefined;
  readonly taskWorkState?: "working" | "waiting_for_children" | "result_available";
  readonly heldForRestart?: boolean;
  readonly terminalRun?: OrchestrationV2Run | undefined;
  readonly reportRuns?: ReadonlyArray<OrchestrationV2Run>;
}

export class ThreadManagementThreadNotFoundError extends Schema.TaggedError<ThreadManagementThreadNotFoundError>()(
  "ThreadManagementThreadNotFoundError",
  {
    projectId: ProjectId,
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found in project ${this.projectId}.`;
  }
}

export class ThreadTranscriptTooLargeError extends Schema.TaggedError<ThreadTranscriptTooLargeError>()(
  "ThreadTranscriptTooLargeError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "The thread transcript exceeds the file attachment limit.";
  }
}

export class ThreadManagementRunNotFoundError extends Schema.TaggedError<ThreadManagementRunNotFoundError>()(
  "ThreadManagementRunNotFoundError",
  {
    threadId: ThreadId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `Run ${this.runId} does not belong to thread ${this.threadId}.`;
  }
}

export class ThreadManagementThreadArchivedError extends Schema.TaggedError<ThreadManagementThreadArchivedError>()(
  "ThreadManagementThreadArchivedError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} is archived and cannot receive messages.`;
  }
}

export class ThreadManagementNoSteerableRunError extends Schema.TaggedError<ThreadManagementNoSteerableRunError>()(
  "ThreadManagementNoSteerableRunError",
  {
    threadId: ThreadId,
    mode: Schema.Literals(["steer", "restart"]),
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} has no running turn that can be ${this.mode === "steer" ? "steered" : "restarted"}.`;
  }
}

export class ThreadManagementRunOutputRejectedError extends Schema.TaggedError<ThreadManagementRunOutputRejectedError>()(
  "ThreadManagementRunOutputRejectedError",
  {
    threadId: ThreadId,
    /** One of a few fixed sentences. What a submission got wrong is in `cause`. */
    problem: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.problem;
  }
}

export class ThreadManagementThreadNotInterruptibleError extends Schema.TaggedError<ThreadManagementThreadNotInterruptibleError>()(
  "ThreadManagementThreadNotInterruptibleError",
  {
    threadId: ThreadId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `Run ${this.runId} is not currently interruptible.`;
  }
}

export class ThreadManagementProjectionLoadError extends Schema.TaggedError<ThreadManagementProjectionLoadError>()(
  "ThreadManagementProjectionLoadError",
  {
    projectId: Schema.optional(ProjectId),
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.projectId === undefined
      ? `Unable to load thread ${this.threadId}.`
      : `Unable to load thread ${this.threadId} in project ${this.projectId}.`;
  }
}

export class ThreadManagementProjectThreadsListError extends Schema.TaggedError<ThreadManagementProjectThreadsListError>()(
  "ThreadManagementProjectThreadsListError",
  {
    projectId: Schema.optional(ProjectId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.projectId === undefined
      ? "Unable to list threads."
      : `Unable to list threads in project ${this.projectId}.`;
  }
}

export class ThreadManagementDurableRunProjectionError extends Schema.TaggedError<ThreadManagementDurableRunProjectionError>()(
  "ThreadManagementDurableRunProjectionError",
  {
    threadId: ThreadId,
    messageId: MessageId,
  },
) {
  override get message(): string {
    return `Message ${this.messageId} was accepted on thread ${this.threadId} without a durable run projection.`;
  }
}

export class ThreadManagementWorktreeRestoreError extends Schema.TaggedError<ThreadManagementWorktreeRestoreError>()(
  "ThreadManagementWorktreeRestoreError",
  {
    threadId: ThreadId,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const detail = this.cause instanceof Error ? ` ${this.cause.message}` : "";
    return `Couldn't recreate the missing workspace of thread ${this.threadId}, so the message was not sent.${detail}`;
  }
}

export class ThreadManagementProviderInstanceDisabledError extends Schema.TaggedError<ThreadManagementProviderInstanceDisabledError>()(
  "ThreadManagementProviderInstanceDisabledError",
  {
    projectId: ProjectId,
    instanceId: ProviderInstanceId,
  },
) {
  override get message(): string {
    return `Provider instance "${this.instanceId}" is disabled for project ${this.projectId}.`;
  }
}

export class ThreadManagementSiblingCreateError extends Schema.TaggedError<ThreadManagementSiblingCreateError>()(
  "ThreadManagementSiblingCreateError",
  {
    phase: Schema.Literals(["create", "start", "record"]),
    index: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const step =
      this.phase === "create"
        ? `create thread ${this.index + 1}`
        : this.phase === "start"
          ? `start thread ${this.index + 1}`
          : `record thread ${this.index + 1} in the parent timeline`;
    return `Unable to ${step}.`;
  }
}

export class ThreadManagementBackgroundWaitError extends Schema.TaggedError<ThreadManagementBackgroundWaitError>()(
  "ThreadManagementBackgroundWaitError",
  {
    threadId: ThreadId,
    reason: Schema.Literals(["unsupported", "unavailable", "failed", "unmatched"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "unsupported":
        return "This provider cannot mark background work as awaited.";
      case "unavailable":
        return "This thread has no live provider session.";
      case "failed":
        return "Failed to update the awaited background work.";
      case "unmatched":
        return "None of these IDs is running background work on this thread, so this request registers no wait for them. If the task already finished, read its output now. Otherwise pass the task ID of a background command or Monitor you started. Subagent, Agent tool, and delegate_task IDs don't go here.";
    }
  }
}

export const ThreadManagementError = Schema.Union([
  ThreadManagementThreadNotFoundError,
  ThreadManagementRunNotFoundError,
  ThreadManagementThreadArchivedError,
  ThreadManagementNoSteerableRunError,
  ThreadManagementRunOutputRejectedError,
  ThreadManagementThreadNotInterruptibleError,
  ThreadManagementProjectionLoadError,
  ThreadManagementProjectThreadsListError,
  ThreadManagementDurableRunProjectionError,
  ThreadManagementProviderInstanceDisabledError,
  ThreadManagementWorktreeRestoreError,
  ThreadManagementSiblingCreateError,
]);
export type ThreadManagementError = typeof ThreadManagementError.Type;

export type ThreadManagementFailure = ThreadManagementError | Orchestrator.OrchestratorV2Error;

export interface ThreadManagementServiceShape {
  readonly searchThreadStream: (
    input: OrchestrationV2SearchThreadInput,
  ) => Stream.Stream<OrchestrationV2SearchThreadResult, Orchestrator.OrchestratorV2Error>;
  readonly searchThread: (
    input: OrchestrationV2SearchThreadInput,
  ) => Effect.Effect<OrchestrationV2SearchThreadResult, Orchestrator.OrchestratorV2Error>;
  readonly dispatch: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<
    Orchestrator.OrchestratorV2DispatchResult,
    Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
  >;
  readonly getThreadHistoryPage: Orchestrator.OrchestratorV2["Service"]["getThreadHistoryPage"];
  readonly getTimelinePage: Orchestrator.OrchestratorV2["Service"]["getTimelinePage"];
  readonly getMessageCount: Orchestrator.OrchestratorV2["Service"]["getMessageCount"];
  readonly getRunCount: Orchestrator.OrchestratorV2["Service"]["getRunCount"];
  readonly getMessagesById: Orchestrator.OrchestratorV2["Service"]["getMessagesById"];
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2GetTurnItemResult, Orchestrator.OrchestratorV2Error>;
  readonly getThreadRecords: Orchestrator.OrchestratorV2["Service"]["getThreadRecords"];
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, Orchestrator.OrchestratorV2Error>;
  readonly getCheckpointContext: Orchestrator.OrchestratorV2["Service"]["getCheckpointContext"];
  readonly getThreadSnapshot: Orchestrator.OrchestratorV2["Service"]["getThreadSnapshot"];
  readonly getThreadTranscript: (
    threadId: ThreadId,
  ) => Effect.Effect<
    OrchestrationV2ThreadTranscript,
    Orchestrator.OrchestratorV2Error | ThreadTranscriptTooLargeError,
    ServerEnvironment.ServerEnvironmentIdentity
  >;
  readonly getThreadSnapshotWindow: Orchestrator.OrchestratorV2["Service"]["getThreadSnapshotWindow"];
  readonly getProjectThreadRecords: <K extends ProjectionRecordField>(
    input: { readonly projectId: ProjectId; readonly threadId: ThreadId },
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) => Effect.Effect<
    ProjectionRecords<K>,
    ThreadManagementProjectionLoadError | ThreadManagementThreadNotFoundError
  >;
  readonly getAgentAwarenessSnapshot: Orchestrator.OrchestratorV2["Service"]["getAgentAwarenessSnapshot"];
  readonly getShellSnapshot: (
    options?: Pick<
      ShellSnapshotOptions,
      | "location"
      | "projectId"
      | "unsettledOnly"
      | "worktreePath"
      | "threadIds"
      | "includeInheritedItems"
    >,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, Orchestrator.OrchestratorV2Error>;
  readonly listActiveSubagentThreadIds: Orchestrator.OrchestratorV2["Service"]["listActiveSubagentThreadIds"];
  readonly countThreads: Orchestrator.OrchestratorV2["Service"]["countThreads"];
  readonly listActiveShellIndex: Orchestrator.OrchestratorV2["Service"]["listActiveShellIndex"];
  readonly listOlderSettledThreads: Orchestrator.OrchestratorV2["Service"]["listOlderSettledThreads"];
  readonly readShellSnapshot: (
    options?: Pick<ShellSnapshotOptions, "location" | "familyOf" | "worktreePath" | "threadIds">,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, Orchestrator.OrchestratorV2Error>,
    Orchestrator.OrchestratorV2Error
  >;
  readonly getThreadShell: Orchestrator.OrchestratorV2["Service"]["getThreadShell"];
  readonly findThreadLineage: Orchestrator.OrchestratorV2["Service"]["findThreadLineage"];
  readonly listAppOwnedChildThreadIds: Orchestrator.OrchestratorV2["Service"]["listAppOwnedChildThreadIds"];
  readonly getThreadLinkMetadata: Orchestrator.OrchestratorV2["Service"]["getThreadLinkMetadata"];
  readonly getThreadTitles: Orchestrator.OrchestratorV2["Service"]["getThreadTitles"];
  /** Omit `projectId` to list every project's threads. Side chats are never listed. */
  readonly listProjectThreads: (input: {
    readonly projectId?: ProjectId | undefined;
    readonly includeSubagents: boolean;
  }) => Effect.Effect<ReadonlyArray<ActiveThreadListEntry>, ThreadManagementError>;
  readonly listProjectThreadPage: <E>(
    input: ThreadManagementListPageInput<E>,
  ) => Effect.Effect<ThreadManagementListPage, ThreadManagementError | E>;
  readonly getReadableThread: (input: {
    readonly threadId: ThreadId;
    readonly runLimit: number;
    readonly parentThreadId?: ThreadId | undefined;
  }) => Effect.Effect<ThreadManagementReadableThread | null, ThreadManagementError>;
  readonly getTimelineMessages: (input: {
    readonly projectId: ProjectId;
    readonly shellId: ThreadId;
    readonly items: ReadonlyArray<OrchestrationV2ThreadProjection["visibleTurnItems"][number]>;
    readonly sourceProjects: ReadonlyMap<ThreadId, ProjectId> | undefined;
  }) => Effect.Effect<
    ReadonlyMap<ThreadId, OrchestrationV2ThreadProjection["messages"]>,
    ThreadManagementError
  >;
  readonly workerRuntimeRequestSourceIds: (
    target: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
    rows: OrchestrationV2ThreadProjection["visibleTurnItems"],
  ) => Effect.Effect<ReadonlySet<ThreadId>, ThreadManagementError>;
  readonly loadDelegatedTaskView: (input: {
    readonly parentThreadId: ThreadId;
    readonly taskId: NodeId;
  }) => Effect.Effect<ThreadManagementDelegatedTaskView | null, ThreadManagementError>;
  readonly waitForDelegatedTask: (input: {
    readonly parentThreadId: ThreadId;
    readonly taskId: NodeId;
    readonly timeoutMs: number;
  }) => Effect.Effect<
    { readonly view: ThreadManagementDelegatedTaskView | null; readonly timedOut: boolean },
    ThreadManagementError
  >;
  readonly requestDelegatedTask: (input: { readonly command: Extract<OrchestrationV2ServerCommand, { readonly type: "delegated_task.request" }> }) => Effect.Effect<{ readonly taskId: NodeId; readonly childThreadId: ThreadId | null; readonly childRunId: RunId | undefined; readonly workspacePreparation: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined }, ThreadManagementFailure | { readonly _tag: "ThreadManagementDelegatedTaskError" }>;
  readonly cancelAppOwnedDelegatedTask: (input: { readonly parentThreadId: ThreadId; readonly taskId: NodeId; readonly reason: string; readonly commandId: CommandId; readonly disposeCommandId: CommandId; readonly orphanCommandId: CommandId; readonly queuedRunCommandId: (runId: RunId) => CommandId; readonly stopDelegatedTasks: ThreadManagementServiceShape["stopDelegatedTasks"] }) => Effect.Effect<{ readonly taskId: NodeId; readonly status: "cancel_requested" | "completed" | "failed" | "cancelled" | "interrupted" }, ThreadManagementFailure | { readonly _tag: "ThreadManagementDelegatedTaskError" }>;
  readonly createSiblingThread: (
    input: ThreadManagementCreateSiblingInput,
  ) => Effect.Effect<
    ThreadManagementCreateSiblingResult,
    ThreadManagementFailure | ThreadManagementSiblingCreateError
  >;
  readonly stopThread: (
    input: ThreadManagementStopInput,
  ) => Effect.Effect<
    ThreadManagementStopResult,
    Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
  >;
  readonly sendToThread: (
    input: ThreadManagementSendInput,
  ) => Effect.Effect<ThreadManagementSendResult, ThreadManagementFailure>;
  /** Stores what the thread's running turn returns, once it fits the schema that turn declared. */
  readonly submitRunOutput: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly json: string;
    readonly expectedRunId?: RunId | undefined;
  }) => Effect.Effect<{ readonly runId: RunId }, ThreadManagementFailure>;
  readonly assertProviderInstanceEnabled: (input: {
    readonly projectId: ProjectId;
    readonly commandId: CommandId;
    readonly instanceId: ProviderInstanceId;
  }) => Effect.Effect<void, ThreadManagementProviderInstanceDisabledError>;
  readonly isProviderInstanceEnabledForProject: (input: {
    readonly projectId: ProjectId;
    readonly instanceId: ProviderInstanceId;
  }) => Effect.Effect<boolean>;
  /** Receipt replays start no work; skip enablement checks with the same command id so settings cannot reject accepted retries. */
  readonly hasReceipt: (commandId: CommandId) => Effect.Effect<boolean>;
  readonly waitForThread: (
    input: ThreadManagementWaitInput,
  ) => Effect.Effect<ThreadManagementWaitResult, ThreadManagementError>;
  /** Waits for the agent's run and automatic follow-ups before settling.
   * A new user turn or an unsuccessful ending leaves the thread active. */
  readonly settleAfterRun: (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => Effect.Effect<void, ThreadManagementFailure>;
  readonly settleThread: (input: {
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly byOwnAgent: boolean;
  }) => Effect.Effect<
    { readonly sequence: number } | { readonly settlesWhenTurnEnds: true },
    Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
  >;
  readonly interruptThread: (
    input: ThreadManagementInterruptInput,
  ) => Effect.Effect<ThreadManagementInterruptResult, ThreadManagementFailure>;
  /**
   * Kills the thread's agent for a provider that no longer responds, then ends
   * its turn as interrupted. Never kills a process other working threads share.
   */
  readonly forceStopThread: (
    input: OrchestrationV2ForceStopThreadInput,
  ) => Effect.Effect<OrchestrationV2ForceStopThreadResult, OrchestrationV2ForceStopThreadError>;
  readonly awaitBackgroundTasks: (input: {
    readonly threadId: ThreadId;
    readonly taskIds: ReadonlyArray<string>;
    readonly awaited: boolean;
  }) => Effect.Effect<
    { readonly matched: ReadonlyArray<string>; readonly unmatched: ReadonlyArray<string> },
    ThreadManagementBackgroundWaitError
  >;
  readonly stopDelegatedTasks: (input: {
    readonly remoteDispatch?: Orchestrator.OrchestratorV2["Service"]["dispatch"];
    readonly threadId: ThreadId;
    readonly commandId: CommandId;
    readonly reason?: string | undefined;
  }) => Effect.Effect<
    void,
    Orchestrator.OrchestratorV2Error | ThreadManagementProviderInstanceDisabledError
  >;
  readonly getThreadEventSequence: Orchestrator.OrchestratorV2["Service"]["getThreadEventSequence"];
  readonly recoverDelegatedTask: Orchestrator.OrchestratorV2["Service"]["recoverDelegatedTask"];
  readonly cancelDelegatedTask: Orchestrator.OrchestratorV2["Service"]["cancelDelegatedTask"];
  readonly delegatedTaskResultPending: Orchestrator.OrchestratorV2["Service"]["delegatedTaskResultPending"];
  readonly streamStoredEvents: Orchestrator.OrchestratorV2["Service"]["streamStoredEvents"];
  readonly streamStoredEventsFrom: Orchestrator.OrchestratorV2["Service"]["streamStoredEventsFrom"];
  readonly streamDomainEvents: Orchestrator.OrchestratorV2["Service"]["streamDomainEvents"];
}

export const LIVE_LISTED_THREAD_STATUSES: ReadonlySet<OrchestrationV2ShellThreadStatus> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export function listedShellStatus(shell: OrchestrationV2ThreadShell): OrchestrationV2ShellThreadStatus {
  if (shell.activityRunStatus != null) return shell.activityRunStatus;
  if (shell.status === "failed") return shell.status;
  return backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ? "waiting" : shell.status;
}

export function threadIsSettled(
  thread: Pick<OrchestrationV2ThreadShell, "settledOverride">,
): boolean {
  return thread.settledOverride === "settled";
}

export function shellIsSnoozed(
  thread: Pick<
    OrchestrationV2ThreadShell,
    "snoozedUntil" | "snoozedAt" | "latestRunCompletedAt" | "status" | "pendingRuntimeRequest"
  >,
  nowMs: number,
): boolean {
  const until = thread.snoozedUntil == null ? null : DateTime.toEpochMillis(thread.snoozedUntil);
  if (until === null || until <= nowMs) return false;
  const snoozedAt = thread.snoozedAt == null ? null : DateTime.toEpochMillis(thread.snoozedAt);
  if (
    thread.pendingRuntimeRequest !== null &&
    (thread.pendingRuntimeRequest.kind !== "user_input" ||
      snoozedAt === null ||
      DateTime.toEpochMillis(thread.pendingRuntimeRequest.createdAt) > snoozedAt)
  ) {
    return false;
  }
  const completedAt =
    thread.latestRunCompletedAt == null
      ? null
      : DateTime.toEpochMillis(thread.latestRunCompletedAt);
  return !(
    thread.status === "failed" &&
    (snoozedAt === null || (completedAt !== null && completedAt > snoozedAt))
  );
}

export function isHumanRuntimeRequestItem(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "user_input_request" ||
    item.type === "approval_request" ||
    (item.type === "user_message" && item.messageId.startsWith("async-answer:"))
  );
}

export const ACTIVE_RUN_STATUSES = [
  "preparing",
  "starting",
  "running",
  "waiting",
] as const satisfies ReadonlyArray<OrchestrationV2Run["status"]>;

export function isActiveRun(run: OrchestrationV2Run): boolean {
  return (ACTIVE_RUN_STATUSES as ReadonlyArray<OrchestrationV2Run["status"]>).includes(run.status);
}

export function isTerminalRunStatus(
  status: OrchestrationV2Run["status"],
): status is ThreadManagementTerminalRunStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

export function latestRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestRestartContinuation(
  runs: ReadonlyArray<OrchestrationV2Run>,
  run: OrchestrationV2Run,
): OrchestrationV2Run {
  let current = run;
  for (let hops = 0; hops < runs.length; hops++) {
    const next = runs.find((candidate) => candidate.restartContinuationOfRunId === current.id);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

export function latestActiveRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestSteerableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(
      (run) =>
        run.status === "running" &&
        run.activeAttemptId !== null &&
        projection.providerTurns.some(
          (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
        ),
    )
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}
