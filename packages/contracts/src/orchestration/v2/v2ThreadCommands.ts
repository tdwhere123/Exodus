import * as Schema from "effect/Schema";

import {
  CommandId,
  GuestMessageId,
  GuestShareId,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ProviderSessionId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../identity/baseSchemas.ts";
import { ChatAttachment } from "../../content/chatAttachment.ts";
import { OrchestrationMessageContext } from "../../content/composerContext.ts";
import { ThreadIssueKey, ThreadIssueLinkSource } from "../../source-control/issue.ts";
import { ModelSelection } from "../../providers/modelSelection.ts";
import { ProviderDriverKind } from "../../identity/providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "../../providers/providerPolicy.ts";
import {
  PullRequestWatchUntil,
  ThreadLinkedPullRequest,
  ThreadPullRequestKey,
  ThreadPullRequestLinkSource,
  ThreadPullRequestSnapshot,
  ThreadPullRequestStack,
  ThreadPullRequestWatch,
} from "../../source-control/threadPullRequest.ts";
import { ThreadTag } from "../threadTags.ts";
import { ThreadTitleRegenerationOutcome } from "../threadTitle.ts";
import {
  OrchestrationV2CreationFields,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2LimitRecoveryUpdate,
  OrchestrationV2LinkOrigin,
  OrchestrationV2Notification,
  OrchestrationV2ThreadForkSourcePoint,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  OrchestrationV2WorkflowOrigin,
  PullRequestWakeSection,
} from "./v2Primitives.ts";
import { OrchestrationV2ProviderThreadNativeMetadata } from "./v2RunRecords.ts";

export const OrchestrationV2ThreadCommandMembers = [
  Schema.Struct({
    type: Schema.Literal("thread.create"),
    ...OrchestrationV2CreationFields,
    commandId: CommandId,
    threadId: ThreadId,
    projectId: ProjectId,
    title: TrimmedNonEmptyString,
    titleRenamed: Schema.optional(Schema.Boolean),
    modelSelection: ModelSelection,
    runtimeMode: RuntimeMode,
    interactionMode: ProviderInteractionMode,
    branch: Schema.NullOr(TrimmedNonEmptyString),
    worktreePath: Schema.NullOr(TrimmedNonEmptyString),
    /** Only the server sets this; a client's thread.create never carries one. */
    linkOrigin: Schema.optional(OrchestrationV2LinkOrigin),
    /** Only the server sets this, with `linkOrigin`, for a linked environment's delegated task. */
    delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
    /** Only the server sets this, for a thread that is a workflow run's agent step. */
    workflowRun: Schema.optional(OrchestrationV2WorkflowOrigin),
    importedNativeThread: Schema.optional(
      Schema.Struct({
        ref: Schema.Struct({
          driver: ProviderDriverKind,
          nativeId: TrimmedNonEmptyString,
          strength: Schema.Literal("strong"),
        }),
        metadata: Schema.optional(OrchestrationV2ProviderThreadNativeMetadata),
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
        scheduledTaskId: Schema.optional(ScheduledTaskId),
        senderThreadId: Schema.optional(ThreadId),
        outputSchema: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
        workspaceStrategy: Schema.optional(OrchestrationV2ThreadLaunchWorkspaceStrategy),
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.archive"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.guest-share.close"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.guest-message.dismiss"),
    commandId: CommandId,
    threadId: ThreadId,
    guestMessageId: GuestMessageId,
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
    limitRecovery: Schema.optional(Schema.NullOr(OrchestrationV2LimitRecoveryUpdate)),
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
    type: Schema.Literal("thread.pull-request.watch"),
    commandId: CommandId,
    threadId: ThreadId,
    ...ThreadPullRequestKey.fields,
    watching: Schema.Boolean,
    /** With `watching`, sets how long the watch holds its thread; absent keeps the current one. */
    until: Schema.optional(PullRequestWatchUntil),
    /** Whether CI was pending with no failure yet when the watch started, so any failure is news. */
    checksPending: Schema.optional(Schema.Boolean),
    link: Schema.optional(
      Schema.Struct({
        url: TrimmedNonEmptyString,
        source: ThreadPullRequestLinkSource,
        repositoryWebUrl: Schema.optional(TrimmedNonEmptyString),
      }),
    ),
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
    ...OrchestrationV2CreationFields,
    commandId: CommandId,
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
    sourcePoint: OrchestrationV2ThreadForkSourcePoint,
    title: Schema.optional(TrimmedNonEmptyString),
    sideChat: Schema.optional(Schema.Boolean),
    createdAt: Schema.optional(Schema.DateTimeUtc),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.merge_back"),
    ...OrchestrationV2CreationFields,
    commandId: CommandId,
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
    sourcePoint: OrchestrationV2ThreadForkSourcePoint,
    createdAt: Schema.optional(Schema.DateTimeUtc),
  }),
  Schema.Struct({
    type: Schema.Literal("provider.switch"),
    commandId: CommandId,
    threadId: ThreadId,
    modelSelection: ModelSelection,
  }),
] as const;

export const OrchestrationV2ThreadInternalCommandMembers = [
  // Guest share commands the server issues after checking T3 Connect and the guest token.
  Schema.Struct({
    type: Schema.Literal("thread.guest-share.open"),
    commandId: CommandId,
    threadId: ThreadId,
    shareId: GuestShareId,
    host: TrimmedNonEmptyString,
    expiresAt: IsoDateTime,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.guest-share.redeem"),
    commandId: CommandId,
    threadId: ThreadId,
    shareId: GuestShareId,
    guestName: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.guest-message.submit"),
    commandId: CommandId,
    threadId: ThreadId,
    shareId: GuestShareId,
    guestMessageId: GuestMessageId,
    text: Schema.String,
    attachments: Schema.optional(Schema.Array(ChatAttachment)),
  }),
  /** Moves a thread to a project rooted at the folder it already works in, so its cwd never changes. */
  Schema.Struct({
    type: Schema.Literal("thread.project.adopt-folder"),
    commandId: CommandId,
    threadId: ThreadId,
    projectId: ProjectId,
  }),
  /**
   * After a push, the thread's watches forget whether their checks were running, since the push
   * can start new ones. Applied to the watches as they are then, so no earlier read overwrites them.
   */
  Schema.Struct({
    type: Schema.Literal("thread.pull-request-watch.checks-reopen"),
    commandId: CommandId,
    threadId: ThreadId,
  }),
  Schema.Struct({
    type: Schema.Literal("thread.pull-request-watch.sync"),
    commandId: CommandId,
    threadId: ThreadId,
    ...ThreadPullRequestKey.fields,
    startedAt: IsoDateTime,
    watch: Schema.NullOr(ThreadPullRequestWatch),
    /**
     * The watch's `checksPending` when this read started. A push that clears it during the read
     * makes the read's answer describe the old head, so the cleared answer stays.
     */
    checksPendingBefore: Schema.optional(Schema.Boolean),
    /** With `watch: null`, the state the ended watch keeps instead of its last saved one. */
    endedWatch: Schema.optional(ThreadPullRequestWatch),
    /** More watches of this thread recorded together, which `wake` also reports on. */
    others: Schema.optional(
      Schema.Array(
        Schema.Struct({
          ...ThreadPullRequestKey.fields,
          startedAt: IsoDateTime,
          watch: Schema.NullOr(ThreadPullRequestWatch),
          checksPendingBefore: Schema.optional(Schema.Boolean),
          endedWatch: Schema.optional(ThreadPullRequestWatch),
          includesRemarks: Schema.optional(Schema.Boolean),
        }),
      ),
    ),
    wake: Schema.optional(
      Schema.Struct({
        messageId: MessageId,
        text: Schema.String,
        notification: OrchestrationV2Notification,
        /** Comments stay worth reading after a push, so the wake outlives a newer head. */
        includesRemarks: Schema.optional(Schema.Boolean),
        /** With `others`, each pull request's own part, in the same order. */
        sections: Schema.optional(Schema.Array(PullRequestWakeSection)),
      }),
    ),
  }),
] as const;
