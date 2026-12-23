import * as Schema from "effect/Schema";

import {
  CommandId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ProviderSessionId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { ChatAttachment } from "../../content/attachment/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/attachment/composerContext.ts";
import {
  ThreadIssueKey,
  ThreadIssueLinkSource,
} from "../../workspace/source-control/issue/issue.ts";
import { ModelSelection } from "../provider/modelSelection.ts";
import { ProviderDriverKind } from "../../protocol/identity/providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "../provider/providerPolicy.ts";
import {
  ThreadLinkedPullRequest,
  ThreadPullRequestKey,
  ThreadPullRequestLinkSource,
  ThreadPullRequestSnapshot,
  ThreadPullRequestStack,
} from "../../workspace/source-control/pull-request/threadPullRequest.ts";
import { ThreadTag } from "../threads/threadTags.ts";
import { ThreadTitleRegenerationOutcome } from "../threads/threadTitle.ts";
import {
  ExecutionCreationFields,
  ExecutionDelegatedFrom,
  ExecutionLimitRecoveryUpdate,
  ExecutionLinkOrigin,
  ExecutionThreadForkSourcePoint,
  ExecutionThreadLaunchWorkspaceStrategy,
  ExecutionWorkflowOrigin,
} from "../records/primitives.ts";
import { ExecutionProviderThreadNativeMetadata } from "../records/runs.ts";
import { ExecutionThreadWorkspace } from "../records/threads.ts";

export const ExecutionThreadCommandMembers = [
  Schema.Struct({
    type: Schema.Literal("thread.create"),
    ...ExecutionCreationFields,
    commandId: CommandId,
    threadId: ThreadId,
    projectId: Schema.NullOr(ProjectId),
    workspace: Schema.optional(ExecutionThreadWorkspace),
    title: TrimmedNonEmptyString,
    titleRenamed: Schema.optional(Schema.Boolean),
    modelSelection: ModelSelection,
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    branch: Schema.NullOr(TrimmedNonEmptyString),
    worktreePath: Schema.NullOr(TrimmedNonEmptyString),
    /** Only the server sets this; a client's thread.create never carries one. */
    linkOrigin: Schema.optional(ExecutionLinkOrigin),
    /** Only the server sets this, with `linkOrigin`, for a linked environment's delegated task. */
    delegatedFrom: Schema.optional(ExecutionDelegatedFrom),
    /** Only the server sets this, for a thread that is a workflow run's agent step. */
    workflowRun: Schema.optional(ExecutionWorkflowOrigin),
    importedNativeThread: Schema.optional(
      Schema.Struct({
        ref: Schema.Struct({
          driver: ProviderDriverKind,
          nativeId: TrimmedNonEmptyString,
          strength: Schema.Literal("strong"),
        }),
        metadata: Schema.optional(ExecutionProviderThreadNativeMetadata),
      }),
    ),
    /**
     * Only the server sets this. The thread and its first run commit together, so no client sees
     * the thread idle before its run exists. The run waits for `workspaceStrategy` when given one.
     */
    initialMessage: Schema.optional(
      Schema.Struct({
        messageId: MessageId,
        text: Schema.String,
        attachments: Schema.Array(ChatAttachment),
        context: Schema.optional(OrchestrationMessageContext),
        titleSeed: Schema.optional(TrimmedNonEmptyString),
        senderThreadId: Schema.optional(ThreadId),
        outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
        workspaceStrategy: Schema.optional(ExecutionThreadLaunchWorkspaceStrategy),
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.archive"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.unarchive"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.delete"),
    commandId: CommandId,
    threadId: ThreadId,
    /** Delete only a thread with no runs and no messages; otherwise succeed without a change. */
    onlyIfUnused: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.settle"),
    commandId: CommandId,
    threadId: ThreadId,
    expectedLatestRunId: Schema.optional(RunId),
    settledAt: Schema.optional(Schema.DateTimeUtc),
  }),
  /** Rejects changes since snapshotAt or any explicit settled override to preserve user actions. */
  Schema.Struct({
    type: Schema.Literal("thread.auto-settle"),
    commandId: CommandId,
    threadId: ThreadId,
    snapshotAt: Schema.DateTimeUtc,
    settledAt: Schema.optional(Schema.DateTimeUtc),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.unsettle"),
    commandId: CommandId,
    threadId: ThreadId,
    reason: Schema.Literal("user"),
    // Undo of a settle restores the Active anchor it cleared instead of moving the thread to the top.
    restoreUnsettledAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.snooze"),
    commandId: CommandId,
    threadId: ThreadId,
    snoozedUntil: IsoDateTime,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.unsnooze"),
    commandId: CommandId,
    threadId: ThreadId,
    reason: Schema.Literal("user"),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.auto-settle.set"),
    commandId: CommandId,
    threadId: ThreadId,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pin"),
    commandId: CommandId,
    threadId: ThreadId,
    orderKey: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.unpin"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.tag.set"),
    commandId: CommandId,
    threadId: ThreadId,
    tag: ThreadTag,
    tagged: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pin.reorder"),
    commandId: CommandId,
    threadId: ThreadId,
    orderKey: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.active.reorder"),
    commandId: CommandId,
    threadId: ThreadId,
    orderKey: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.visit"),
    commandId: CommandId,
    threadId: ThreadId,
    visitedAt: IsoDateTime,
    // The user opened the thread, as opposed to new activity on an open one.
    // Older servers ignore both fields and only move the read watermark.
    opened: Schema.optional(Schema.Boolean),
    searchQuery: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.mark-unread"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.metadata.update"),
    commandId: CommandId,
    threadId: ThreadId,
    title: Schema.optional(TrimmedNonEmptyString),
    regenerateTitle: Schema.optional(Schema.Boolean),
    branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    expectedWorktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    expectedBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
    /** A message queued in the same commit, so a workspace change cannot settle the thread first. */
    continuation: Schema.optional(Schema.Struct({ messageId: MessageId, text: Schema.String })),
    /** Reject unless no message or run has landed on this thread. */
    expectedEmpty: Schema.optional(Schema.Boolean),
    /** Records whether a reused-thread launch claim includes an initialMessage. */
    launchHasInitialMessage: Schema.optional(Schema.Boolean),
    limitRecovery: Schema.optional(Schema.NullOr(ExecutionLimitRecoveryUpdate)),
    /** Link (object) or unlink (null) a pull request; absent leaves it unchanged. */
    linkedPullRequest: Schema.optional(Schema.NullOr(ThreadLinkedPullRequest)),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pull-request.link"),
    commandId: CommandId,
    threadId: ThreadId,
    ...ThreadPullRequestKey.fields,
    url: TrimmedNonEmptyString,
    source: ThreadPullRequestLinkSource,
    repositoryWebUrl: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pull-request.unlink"),
    commandId: CommandId,
    threadId: ThreadId,
    ...ThreadPullRequestKey.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pull-request-link.sync"),
    commandId: CommandId,
    threadId: ThreadId,
    ...ThreadPullRequestKey.fields,
    snapshot: ThreadPullRequestSnapshot,
    stack: Schema.NullOr(ThreadPullRequestStack),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.issue.link"),
    commandId: CommandId,
    threadId: ThreadId,
    ...ThreadIssueKey.fields,
    projectId: ProjectId,
    url: TrimmedNonEmptyString,
    displayKey: TrimmedNonEmptyString,
    title: TrimmedNonEmptyString,
    source: ThreadIssueLinkSource,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.issue.unlink"),
    commandId: CommandId,
    threadId: ThreadId,
    ...ThreadIssueKey.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pull-request.sync"),
    commandId: CommandId,
    threadId: ThreadId,
    projectId: ProjectId,
    snapshotSequence: NonNegativeInt,
    expected: Schema.Struct({
      workspaceRoot: TrimmedNonEmptyString,
      branch: Schema.NullOr(TrimmedNonEmptyString),
      worktreePath: Schema.NullOr(TrimmedNonEmptyString),
      linkedPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
      branchPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
    }),
    branchPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
    linkedPullRequest: Schema.optional(ThreadLinkedPullRequest),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.title.regeneration.complete"),
    commandId: CommandId,
    threadId: ThreadId,
    requestId: CommandId,
    title: Schema.optional(TrimmedNonEmptyString),
    outcome: Schema.optional(ThreadTitleRegenerationOutcome),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.runtime-mode.set"),
    commandId: CommandId,
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.interaction-mode.set"),
    commandId: CommandId,
    threadId: ThreadId,
    interactionMode: ProviderInteractionMode,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.model-selection.set"),
    commandId: CommandId,
    threadId: ThreadId,
    modelSelection: ModelSelection,
  }),
  Schema.Struct({
    type: Schema.Literal("provider-session.detach"),
    commandId: CommandId,
    threadId: ThreadId,
    providerSessionId: ProviderSessionId,
    reason: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.fork"),
    ...ExecutionCreationFields,
    commandId: CommandId,
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
    sourcePoint: ExecutionThreadForkSourcePoint,
    title: Schema.optional(TrimmedNonEmptyString),
    sideChat: Schema.optional(Schema.Boolean),
    createdAt: Schema.optional(Schema.DateTimeUtc),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.merge_back"),
    ...ExecutionCreationFields,
    commandId: CommandId,
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
    sourcePoint: ExecutionThreadForkSourcePoint,
    createdAt: Schema.optional(Schema.DateTimeUtc),
  }),
  Schema.Struct({
    type: Schema.Literal("provider.switch"),
    commandId: CommandId,
    threadId: ThreadId,
    modelSelection: ModelSelection,
  }),
] as const;

export const ExecutionThreadInternalCommandMembers = [
  /** Moves a thread to a project rooted at the folder it already works in, so its cwd never changes. */
  Schema.Struct({
    type: Schema.Literal("thread.project.adopt-folder"),
    commandId: CommandId,
    threadId: ThreadId,
    projectId: ProjectId,
  }),
] as const;
