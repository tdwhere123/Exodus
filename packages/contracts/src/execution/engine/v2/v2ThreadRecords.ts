import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  IsoDateTime,
  MessageId,
  NodeId,
  NonNegativeInt,
  PlanId,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../../protocol/identity/baseSchemas.ts";
import { ChatAttachment } from "../../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../../content/attachment/composerContext.ts";
import { ThreadIssueLink } from "../../../workspace/source-control/issue/issue.ts";
import { ModelSelection } from "../../provider/modelSelection.ts";
import { ProviderInstanceId } from "../../../protocol/identity/providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "../../provider/providerPolicy.ts";
import {
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "../../../workspace/source-control/pull-request/threadPullRequest.ts";
import { StoredThreadTags } from "../threads/threadTags.ts";
import {
  LenientThreadOpens,
  OrchestrationV2Actor,
  OrchestrationV2AppThreadLineage,
  OrchestrationV2CreationFields,
  OrchestrationV2CreationSource,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2IdleCompaction,
  OrchestrationV2LastTitleRegeneration,
  OrchestrationV2LimitRecovery,
  OrchestrationV2LinkedSender,
  OrchestrationV2LinkOrigin,
  OrchestrationV2Notification,
  OrchestrationV2WorkflowOrigin,
} from "./v2Primitives.ts";
import type { OrchestrationV2Run } from "./v2RunRecords.ts";

export const OrchestrationV2HeldQueueDisposition = Schema.Struct({
  action: Schema.Literals(["resume_then_send", "clear_and_send"]),
  expectedPauseVersion: PositiveInt,
});
export type OrchestrationV2HeldQueueDisposition = typeof OrchestrationV2HeldQueueDisposition.Type;

export const OrchestrationV2QueuePause = Schema.Struct({
  version: PositiveInt,
  hold: Schema.NullOr(
    Schema.Struct({
      reason: Schema.Literal("user_stop"),
      runId: RunId,
      interruptCommandId: CommandId,
      steerClear: Schema.Union([
        Schema.Struct({ status: Schema.Literal("pending"), messageIds: Schema.Array(MessageId) }),
        Schema.Struct({ status: Schema.Literal("returning"), messageIds: Schema.Array(MessageId) }),
        Schema.Struct({ status: Schema.Literal("unknown"), messageIds: Schema.Array(MessageId) }),
        Schema.Struct({
          status: Schema.Literal("reconciled"),
          messageIds: Schema.Array(MessageId),
        }),
      ]),
    }),
  ),
});
export type OrchestrationV2QueuePause = typeof OrchestrationV2QueuePause.Type;

export const OrchestrationV2AppThread = Schema.Struct({
  ...OrchestrationV2CreationFields,
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  providerInstanceId: ProviderInstanceId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  linkedPullRequest: Schema.optional(Schema.NullOr(ThreadLinkedPullRequest)),
  pullRequests: Schema.optional(Schema.Array(ThreadPullRequestLink)),
  branchPullRequest: Schema.optional(Schema.NullOr(ThreadLinkedPullRequest)),
  /** Issues linked to this thread; optional so pre-linking servers still decode. */
  issues: Schema.optional(Schema.Array(ThreadIssueLink)),
  activeProviderThreadId: Schema.NullOr(ProviderThreadId),
  linkOrigin: Schema.optional(OrchestrationV2LinkOrigin),
  delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
  workflowRun: Schema.optional(OrchestrationV2WorkflowOrigin),
  lineage: OrchestrationV2AppThreadLineage,
  forkedFrom: Schema.NullOr(
    Schema.Union([
      Schema.Struct({ type: Schema.Literal("run"), threadId: ThreadId, runId: RunId }),
      Schema.Struct({ type: Schema.Literal("node"), nodeId: NodeId }),
      Schema.Struct({
        type: Schema.Literal("provider_thread"),
        providerThreadId: ProviderThreadId,
        providerTurnId: Schema.optional(ProviderTurnId),
      }),
    ]),
  ),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  archivedAt: Schema.NullOr(Schema.DateTimeUtc),
  settledOverride: Schema.NullOr(Schema.Literals(["settled", "active"])).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  settledAt: Schema.NullOr(Schema.DateTimeUtc).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  unsettledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  snoozedUntil: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  snoozedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  lastSnoozeWakeAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  limitRecovery: Schema.optional(Schema.NullOr(OrchestrationV2LimitRecovery)),
  queuePause: Schema.optionalKey(OrchestrationV2QueuePause),
  pinnedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  autoSettleDisabledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  pinOrderKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  activeOrderKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  /** Absent on threads written before tags existed; read as empty. */
  tags: Schema.optional(StoredThreadTags),
  lastVisitedAt: Schema.NullOr(Schema.DateTimeUtc).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  opens: Schema.optional(LenientThreadOpens),
  titleRegeneration: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        requestId: CommandId,
        startedAt: Schema.DateTimeUtc,
      }),
    ),
  ),
  lastTitleRegeneration: Schema.optional(Schema.NullOr(OrchestrationV2LastTitleRegeneration)),
  /** Set by a rename or a naming launch until a generated title replaces it; absent reads false. */
  titleRenamed: Schema.optional(Schema.Boolean),
  rollbackRequestId: Schema.optional(CommandId),
  rollbackFailure: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        requestId: CommandId,
        message: TrimmedNonEmptyString,
      }),
    ),
  ),
  /** Repositories a completed rewind left as they were: none had a snapshot to go back to. */
  rollbackUnrestored: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        requestId: CommandId,
        repositories: Schema.Array(TrimmedNonEmptyString),
      }),
    ),
  ),
  deletedAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type OrchestrationV2AppThread = typeof OrchestrationV2AppThread.Type;

/** A visit changes read state only, so its event leaves the rest of the thread out. */
export const OrchestrationV2ThreadVisit = Schema.Struct({
  lastVisitedAt: OrchestrationV2AppThread.fields.lastVisitedAt,
  opens: OrchestrationV2AppThread.fields.opens,
});
export type OrchestrationV2ThreadVisit = typeof OrchestrationV2ThreadVisit.Type;

export function applyOrchestrationV2ThreadVisit<Thread extends OrchestrationV2AppThread>(
  thread: Thread,
  visit: OrchestrationV2ThreadVisit,
): Thread {
  return {
    ...thread,
    lastVisitedAt: visit.lastVisitedAt,
    ...(visit.opens === undefined ? {} : { opens: visit.opens }),
  };
}

/** A thread another agent drives: a local subagent or a task delegated from a linked environment. */
export const isDelegatedAppThread = (
  thread: Pick<OrchestrationV2AppThread, "lineage" | "delegatedFrom">,
): boolean =>
  // MCP-launched threads store `delegatedFrom: null` at runtime, so check both absent shapes.
  thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom != null;

/** Provider-native children cannot receive messages; T3 delegate_task children can. */
export function isProviderNativeSubagentThread(
  thread: Pick<OrchestrationV2AppThread, "lineage" | "creationSource">,
): boolean {
  return thread.lineage.relationshipToParent === "subagent" && thread.creationSource === "provider";
}

export const IDLE_COMPACTION_TEXT = "/compact";

interface CompactionMessageFields {
  readonly role: string;
  readonly text: string;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
  readonly createdBy?: OrchestrationV2Actor | undefined;
  readonly creationSource?: OrchestrationV2CreationSource | undefined;
  readonly idleCompaction?: OrchestrationV2IdleCompaction | undefined;
}

/** A prompt that only asks the provider to compact, so its turn is the compaction itself. */
export function isCompactionCommandMessage(message: CompactionMessageFields): boolean {
  return (
    message.role === "user" &&
    /^\/compact(?:\s|$)/i.test(message.text.trimStart()) &&
    (message.attachments?.length ?? 0) === 0
  );
}

const LEADING_COMMAND = /^\s*(?:\/|\p{Sc}[a-zA-Z0-9:_-]*[a-zA-Z])/u;

export function hasLeadingProviderCommand(text: string): boolean {
  return LEADING_COMMAND.test(text);
}

/**
 * Who sent a message, in a line the model reads before its text, or the text unchanged when a
 * person typed it. Providers parse slash commands and skill mentions such as `$deploy` from the
 * start of a prompt, so those stay as sent.
 */
export function withMessageSenderNote(
  message: {
    readonly createdBy: OrchestrationV2Actor;
    readonly creationSource: OrchestrationV2CreationSource;
    readonly scheduledTaskId?: ScheduledTaskId | undefined;
    readonly senderThreadId?: ThreadId | undefined;
    readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  },
  text: string,
): string {
  const agent = message.createdBy === "agent";
  const note =
    agent && message.linkedSender !== undefined
      ? `[Exodus: the agent in Exodus thread ${JSON.stringify(message.linkedSender.threadId)} on linked environment ${JSON.stringify(message.linkedSender.environmentId)} sent this message, not the user.]`
      : agent && message.senderThreadId !== undefined
        ? `[Exodus: the agent in Exodus thread ${JSON.stringify(message.senderThreadId)} sent this message, not the user.]`
        : message.scheduledTaskId !== undefined
          ? `[Exodus: scheduled task ${JSON.stringify(message.scheduledTaskId)} sent this prompt, not the user typing in this chat.]`
          : agent && message.creationSource === "mcp"
            ? "[Exodus: this message came through Exodus's tools, not from the user typing in this chat.]"
            : undefined;
  if (note === undefined || hasLeadingProviderCommand(text)) return text;
  return text === "" ? note : `${note}\n\n${text}`;
}

export type OrchestrationV2GoalCommand =
  | { readonly type: "show" }
  | { readonly type: "clear" }
  | { readonly type: "pause" }
  | { readonly type: "resume" }
  | { readonly type: "set"; readonly objective: string };

/** Reads a `/goal` control message. Messages with attachments are ordinary prompts. */
export function parseGoalCommand(message: {
  readonly text: string;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
}): OrchestrationV2GoalCommand | null {
  if ((message.attachments?.length ?? 0) > 0) return null;
  const match = /^\/goal(?:\s+([\s\S]*))?$/u.exec(message.text.trim());
  if (match === null) return null;
  const argument = (match[1] ?? "").trim();
  switch (argument.toLowerCase()) {
    case "":
    case "edit":
      return { type: "show" };
    case "clear":
      return { type: "clear" };
    case "pause":
      return { type: "pause" };
    case "resume":
      return { type: "resume" };
    default:
      return { type: "set", objective: argument };
  }
}

/** Why T3 Code sent this `/compact` on its own, or undefined for one someone asked for. */
export function idleCompactionOf(
  message: CompactionMessageFields,
): OrchestrationV2IdleCompaction | undefined {
  if (!isCompactionCommandMessage(message)) return undefined;
  if (message.idleCompaction !== undefined) return message.idleCompaction;
  // Servers before `idleCompaction` marked their own as agent-created.
  return message.createdBy === "agent" && message.creationSource === "server"
    ? "beforeCacheExpires"
    : undefined;
}

export const OrchestrationV2ConversationMessage = Schema.Struct({
  /** A server-attested follow-up. The resolved question and its Bot-authored reply remain immutable. */
  workerQuestionOverride: Schema.optional(
    Schema.Struct({
      requestId: RuntimeRequestId,
      answers: Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Array(Schema.String)]),
      ),
    }),
  ),
  notification: Schema.optional(OrchestrationV2Notification),
  ...OrchestrationV2CreationFields,
  scheduledTaskId: Schema.optional(ScheduledTaskId),
  /** A message that named no model; it runs on the thread's selection at start. */
  followsThreadSelection: Schema.optional(Schema.Literal(true)),
  senderThreadId: Schema.optional(ThreadId),
  linkedSender: Schema.optional(OrchestrationV2LinkedSender),
  idleCompaction: Schema.optional(OrchestrationV2IdleCompaction),
  /**
   * The message is the script a provider-native workflow run executes, not prose. Clients show
   * the workflow's opening instead and keep the script behind a disclosure.
   */
  workflowScript: Schema.optional(Schema.Boolean),
  id: MessageId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  nodeId: Schema.NullOr(NodeId),
  role: Schema.Literals(["user", "assistant", "system"]),
  text: Schema.String,
  context: Schema.optional(OrchestrationMessageContext),
  attachments: Schema.Array(ChatAttachment),
  streaming: Schema.Boolean,
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  delegatedCompletion: Schema.optional(
    Schema.Struct({
      parentRunId: RunId,
      generation: PositiveInt,
      taskIds: Schema.Array(NodeId),
    }),
  ),
});
export type OrchestrationV2ConversationMessage = typeof OrchestrationV2ConversationMessage.Type;

export function isPlainTextQueuedMessage(message: OrchestrationV2ConversationMessage | undefined) {
  return (
    message?.role === "user" &&
    message.attachments.length === 0 &&
    (message.context?.records.length ?? 0) === 0 &&
    message.workerQuestionOverride === undefined &&
    message.delegatedCompletion === undefined &&
    message.notification === undefined &&
    message.workflowScript !== true
  );
}

/** An independent queued run cannot always be folded into the active reply. */
export function queuedMessageForSteer(
  run: Pick<OrchestrationV2Run, "freshContext"> & {
    readonly outputSchema?: OrchestrationV2Run["outputSchema"] | true;
  },
  message: OrchestrationV2ConversationMessage | undefined,
): OrchestrationV2ConversationMessage | undefined {
  return message !== undefined &&
    message.delegatedCompletion === undefined &&
    message.notification === undefined &&
    run.freshContext !== true &&
    run.outputSchema === undefined
    ? message
    : undefined;
}

export const OrchestrationV2PlanStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: TrimmedNonEmptyString,
  status: Schema.Literals(["pending", "running", "completed"]),
  durationAnchorAt: Schema.optional(IsoDateTime),
  durationMs: Schema.optional(NonNegativeInt),
});
export type OrchestrationV2PlanStep = typeof OrchestrationV2PlanStep.Type;

export const OrchestrationV2UserInputQuestion = Schema.Struct({
  id: TrimmedNonEmptyString,
  header: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  options: Schema.Array(
    Schema.Struct({
      label: TrimmedNonEmptyString,
      description: TrimmedNonEmptyString,
      value: Schema.optional(Schema.String),
      preview: Schema.optional(Schema.String),
    }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
  initialAnswer: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
});
export type OrchestrationV2UserInputQuestion = typeof OrchestrationV2UserInputQuestion.Type;

const OrchestrationV2PlanArtifactBaseFields = {
  id: PlanId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  nodeId: NodeId,
  status: Schema.Literals(["draft", "active", "completed", "superseded"]),
  detailInTurnItem: Schema.optional(Schema.Literal(true)),
} as const;

export const OrchestrationV2PlanArtifact = Schema.Union([
  Schema.Struct({
    ...OrchestrationV2PlanArtifactBaseFields,
    kind: Schema.Literal("proposed_plan"),
    markdown: Schema.String,
  }),
  Schema.Struct({
    ...OrchestrationV2PlanArtifactBaseFields,
    kind: Schema.Literal("todo_list"),
    steps: Schema.Array(OrchestrationV2PlanStep),
    explanation: Schema.optional(Schema.String),
  }),
]);
export type OrchestrationV2PlanArtifact = typeof OrchestrationV2PlanArtifact.Type;

export const OrchestrationV2CheckpointScope = Schema.Struct({
  id: CheckpointScopeId,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  nodeId: NodeId,
  parentScopeId: Schema.NullOr(CheckpointScopeId),
  providerThreadId: Schema.NullOr(ProviderThreadId),
  kind: Schema.Literals(["root_run", "subagent", "tool", "provider_thread", "manual"]),
  ordinalWithinParent: NonNegativeInt,
  advancesAppRunCount: Schema.Boolean,
  cwd: TrimmedNonEmptyString,
  /** Repository scopes: the folder's display name. */
  label: Schema.optionalKey(TrimmedNonEmptyString),
  /**
   * Set on a repository scope: one tracked Git folder the thread reaches, a child of the root
   * scope, holding the tracked path (it stays the same when `cwd` moves). Such a scope uses kind
   * `manual`, because clients already released reject a kind they do not know.
   */
  repositoryPath: Schema.optionalKey(TrimmedNonEmptyString),
  createdAt: Schema.DateTimeUtc,
});
export type OrchestrationV2CheckpointScope = typeof OrchestrationV2CheckpointScope.Type;

export const OrchestrationV2CheckpointFileSummary = Schema.Struct({
  // Exact, as git reports it: file names may start or end with whitespace.
  path: Schema.NonEmptyString,
  kind: TrimmedNonEmptyString,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type OrchestrationV2CheckpointFileSummary = typeof OrchestrationV2CheckpointFileSummary.Type;

/** Sent only when the wire carries a prefix of `files`; the totals cover the full list. */
export const OrchestrationV2CheckpointFileTotals = Schema.Struct({
  count: NonNegativeInt,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type OrchestrationV2CheckpointFileTotals = typeof OrchestrationV2CheckpointFileTotals.Type;

export const OrchestrationV2Checkpoint = Schema.Struct({
  id: CheckpointId,
  threadId: ThreadId,
  scopeId: CheckpointScopeId,
  runId: Schema.NullOr(RunId),
  nodeId: NodeId,
  parentCheckpointId: Schema.NullOr(CheckpointId),
  ordinalWithinScope: NonNegativeInt,
  appRunOrdinal: Schema.NullOr(PositiveInt),
  ref: CheckpointRef,
  status: Schema.Literals(["ready", "missing", "error", "stale"]),
  files: Schema.Array(OrchestrationV2CheckpointFileSummary),
  filesTotal: Schema.optionalKey(OrchestrationV2CheckpointFileTotals),
  capturedAt: Schema.DateTimeUtc,
});
export type OrchestrationV2Checkpoint = typeof OrchestrationV2Checkpoint.Type;

/**
 * The checkpoint a file rewind to run `targetOrdinal` restores a tracked repository to, given that
 * repository scope's checkpoints. Its records are sparse: the first snapshot at or after the
 * target is the target's own, or the baseline taken before the first later run that changed the
 * repository. Null when no later run changed it, or when that state was never snapshotted.
 */
export function repositoryRewindCheckpoint<
  Checkpoint extends Pick<OrchestrationV2Checkpoint, "ordinalWithinScope" | "runId" | "status">,
>(checkpoints: ReadonlyArray<Checkpoint>, targetOrdinal: number): Checkpoint | null {
  let first: Checkpoint | undefined;
  for (const checkpoint of checkpoints) {
    if (checkpoint.status !== "ready" || checkpoint.ordinalWithinScope < targetOrdinal) continue;
    if (first === undefined || checkpoint.ordinalWithinScope < first.ordinalWithinScope)
      first = checkpoint;
  }
  if (first === undefined) return null;
  // A later run's own checkpoint holds that run's changes, not the state before them.
  if (first.ordinalWithinScope !== targetOrdinal && first.runId !== null) return null;
  // A run whose snapshot failed in between may have changed the repository unrecorded.
  const end = first.ordinalWithinScope;
  const unrecorded = checkpoints.some(
    (checkpoint) =>
      checkpoint.runId !== null &&
      (checkpoint.status === "error" || checkpoint.status === "missing") &&
      checkpoint.ordinalWithinScope > targetOrdinal &&
      checkpoint.ordinalWithinScope < end,
  );
  return unrecorded ? null : first;
}

export const OrchestrationV2CheckpointRollbackRequest = Schema.Struct({
  scopeId: CheckpointScopeId,
  checkpointId: CheckpointId,
  requestedAt: Schema.DateTimeUtc,
});
export type OrchestrationV2CheckpointRollbackRequest =
  typeof OrchestrationV2CheckpointRollbackRequest.Type;

export class OrchestrationV2CheckpointUnavailableError extends Schema.TaggedError<OrchestrationV2CheckpointUnavailableError>()(
  "OrchestrationV2CheckpointUnavailableError",
  {
    threadId: ThreadId,
    target: Schema.String,
  },
) {
  override get message(): string {
    return `Rollback target ${this.target} is unavailable for thread ${this.threadId}.`;
  }
}
