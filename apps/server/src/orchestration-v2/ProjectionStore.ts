import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import type {
  CheckpointId,
  CheckpointScopeId,
  GuestShareId,
  MessageId,
  NodeId,
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2ThreadLinkMetadata,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2ThreadShellSnapshot,
  OrchestrationV2TurnItem,
  OrchestrationV2SearchThreadInput,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2ThreadHistoryPage,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Stream from "effect/Stream";

import { makeThreadFind } from "./ThreadFind.ts";
import {
  makeSqliteEventApplier,
  ProviderBatchProjectionState,
} from "./projection/apply/sqliteEventApplier.ts";
import type { ProjectionStoreV2Error } from "./projection/errors.ts";
import { makeHistoryWindow } from "./projection/historyWindow.ts";
import {
  makeLocalTimeline,
  type ProjectionTimelinePage,
  type ProjectionTimelinePageOptions,
} from "./projection/localTimeline.ts";
import { makeCanonicalProjection } from "./projection/queries/canonicalProjection.ts";
import { makeProjectionSqlFragments } from "./projection/queries/canonicalRecordQueries.ts";
import {
  makeCheckpointQueries,
  type ProjectionCheckpointCaptureContext,
  type ProjectionCheckpointRollbackContext,
} from "./projection/queries/checkpointQueries.ts";
import {
  controlReadError,
  makeControlQueries,
  type ProjectionProviderControlTarget,
  type ProjectionRuntimeRecoveryState,
} from "./projection/queries/controlQueries.ts";
import {
  makeDelegatedQueries,
  type ProjectionRecords,
  type ThreadRecordLookup,
} from "./projection/queries/delegatedQueries.ts";
import {
  makeRecoveryQueries,
  type ProjectionLimitRecoveryCandidate,
  type ProjectionRecoveryKind,
  type ProjectionSettlementCandidate,
  type ProjectionThreadPullRequests,
} from "./projection/queries/recoveryQueries.ts";
import { makeThreadSnapshotQueries } from "./projection/queries/threadSnapshot.ts";
import { makeRetainedHistory, type RetainedWindowOptions } from "./projection/retainedHistory.ts";
import type { ProjectionCheckpointContext, PullRequestThread } from "./projection/codecs.ts";
import { makeShellQueries } from "./projection/shellQueries.ts";
import { makeShellRowQueries } from "./projection/shellRowQueries.ts";
import type {
  ActiveShellIndexEntry,
  ActiveThreadListEntry,
  AgentAwarenessThread,
  OlderSettledThreadsListing,
  OlderSettledThreadsQuery,
  ShellSnapshotOptions,
} from "./projection/shellState.ts";
import { makeThreadListings } from "./projection/threadListings.ts";
import { makeTimelineIndex } from "./projection/timelineIndex.ts";

export {
  encodeProviderThreadPayload,
  encodeSubagentPayload,
  encodeTurnItemPayload,
  type ProjectionCheckpointContext,
} from "./projection/codecs.ts";
export {
  ProjectionStoreApplyEventError,
  ProjectionStoreReadError,
  ProjectionStoreSetupError,
  ProjectionStoreThreadNotFoundError,
  ProjectionStoreV2Error,
} from "./projection/errors.ts";
export type {
  ProjectionTimelinePage,
  ProjectionTimelinePageOptions,
} from "./projection/localTimeline.ts";
export {
  threadShellFromProjection,
  type ActiveShellIndexEntry,
  type ActiveThreadListEntry,
  type AgentAwarenessThread,
  type OlderSettledThreadsListing,
  type OlderSettledThreadsQuery,
  type ShellSnapshotOptions,
} from "./projection/shellState.ts";
export type {
  ProjectionCheckpointCaptureContext,
  ProjectionCheckpointRollbackContext,
} from "./projection/queries/checkpointQueries.ts";
export type {
  ProjectionProviderControlTarget,
  ProjectionRuntimeRecoveryState,
} from "./projection/queries/controlQueries.ts";
export type {
  ProjectionRecordField,
  ProjectionRecordFilter,
  ProjectionRecords,
} from "./projection/queries/delegatedQueries.ts";
export type {
  ProjectionLimitRecoveryCandidate,
  ProjectionRecoveryKind,
  ProjectionSettlementCandidate,
  ProjectionThreadPullRequests,
} from "./projection/queries/recoveryQueries.ts";
export { forkInheritedRunOrdinals, inheritedRunFork } from "./projection/timelineVisibility.ts";
export { applyToProjection, emptyProjection } from "./projection/apply/inMemoryApplier.ts";
export {
  ProviderBatchProjectionState,
  writeThreadTouches,
  type ProviderBatchProjection,
} from "./projection/apply/sqliteEventApplier.ts";

export const ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION = 2;

export interface ProjectionProviderControlContext {
  readonly providerThread: OrchestrationV2ThreadProjection["providerThreads"][number] | undefined;
  readonly providerTurn: OrchestrationV2ProviderTurn | undefined;
  readonly attempt: OrchestrationV2ThreadProjection["attempts"][number] | undefined;
  readonly message: OrchestrationV2ConversationMessage | undefined;
  readonly run: OrchestrationV2Run | undefined;
}

export type ProjectionPendingUserInputs = Pick<
  OrchestrationV2ThreadProjection,
  "runtimeRequests" | "nodes" | "turnItems"
>;

export type ProjectionThreadProviderContext = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "providerSessions" | "providerThreads"
>;
export interface ProjectionRuntimeResponseContext {
  readonly request: OrchestrationV2ThreadProjection["runtimeRequests"][number] | undefined;
  readonly node: OrchestrationV2ThreadProjection["nodes"][number] | undefined;
  readonly item: OrchestrationV2ThreadProjection["turnItems"][number] | undefined;
  readonly session: OrchestrationV2ThreadProjection["providerSessions"][number] | undefined;
}

export interface ProjectionStoreV2Shape {
  readonly searchThreadStream: (
    input: OrchestrationV2SearchThreadInput,
  ) => Stream.Stream<OrchestrationV2SearchThreadResult, ProjectionStoreV2Error>;
  readonly searchThread: (
    input: OrchestrationV2SearchThreadInput,
  ) => Effect.Effect<OrchestrationV2SearchThreadResult, ProjectionStoreV2Error>;
  /** Files thread deletion may remove; `includeShownByLiveFork` adds ones a live fork shows. */
  readonly getThreadAttachmentIds: (
    threadId: ThreadId,
    options?: { readonly includeShownByLiveFork?: boolean },
  ) => Effect.Effect<ReadonlyArray<string>, ProjectionStoreV2Error>;
  readonly getThreadHistoryPage: (
    threadId: ThreadId,
    cursor: string,
    throughEntryId?: string,
    conversationOnly?: boolean,
    workMode?: "deferred" | "work",
  ) => Effect.Effect<OrchestrationV2ThreadHistoryPage, ProjectionStoreV2Error>;
  readonly getTimelinePage: (
    threadId: ThreadId,
    options: ProjectionTimelinePageOptions,
  ) => Effect.Effect<ProjectionTimelinePage, ProjectionStoreV2Error>;
  readonly getMessageCount: (threadId: ThreadId) => Effect.Effect<number, ProjectionStoreV2Error>;
  /** Bytes of tool output a transcript export is sure to hold, or 0 when it can fit in `limit`. */
  readonly getTranscriptByteFloor: (
    threadId: ThreadId,
    limit: number,
  ) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getSubagentCount: (threadId: ThreadId) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getRunCount: (threadId: ThreadId) => Effect.Effect<number, ProjectionStoreV2Error>;
  /** Child threads of the thread's app-owned tasks, in task order, without decoding the tasks. */
  readonly listAppOwnedChildThreadIds: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, ProjectionStoreV2Error>;
  readonly hasPendingDelegatedCompletion: (
    childThreadId: ThreadId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly getNextTurnItemOrdinal: (
    threadId: ThreadId,
  ) => Effect.Effect<number, ProjectionStoreV2Error>;
  readonly getTurnItem: (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) => Effect.Effect<OrchestrationV2TurnItem | null, ProjectionStoreV2Error>;
  readonly getMessagesById: (
    threadId: ThreadId,
    messageIds: ReadonlyArray<MessageId>,
  ) => Effect.Effect<
    ReadonlyMap<MessageId, OrchestrationV2ConversationMessage>,
    ProjectionStoreV2Error
  >;
  readonly getThreadRecords: ThreadRecordLookup;

  readonly apply: (
    event: OrchestrationV2DomainEvent,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
  readonly getPullRequestSnapshot: (options: {
    readonly threadId?: ThreadId;
    readonly unsettledOnly?: boolean;
  }) => Effect.Effect<
    {
      readonly snapshotSequence: number;
      readonly threads: ReadonlyArray<PullRequestThread>;
    },
    ProjectionStoreV2Error
  >;
  readonly getAgentAwarenessSnapshot: (
    threadId?: ThreadId,
  ) => Effect.Effect<
    { readonly snapshotSequence: number; readonly threads: ReadonlyArray<AgentAwarenessThread> },
    ProjectionStoreV2Error
  >;
  readonly getShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<OrchestrationV2ThreadShellSnapshot, ProjectionStoreV2Error>;
  readonly listActiveSubagentThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ProjectionStoreV2Error
  >;
  /** Threads that are not deleted, archived ones included. */
  readonly countThreads: () => Effect.Effect<number, ProjectionStoreV2Error>;
  /** Every active thread, in shell order. */
  readonly listActiveShellIndex: () => Effect.Effect<
    ReadonlyArray<ActiveShellIndexEntry>,
    ProjectionStoreV2Error
  >;
  /** Every active thread, or one project's. */
  readonly listActiveThreads: (
    projectId?: ProjectId,
  ) => Effect.Effect<ReadonlyArray<ActiveThreadListEntry>, ProjectionStoreV2Error>;
  /** Older settled thread ids below a cursor, newest settle first, and per-project counts. */
  readonly listOlderSettledThreads: (
    query: OlderSettledThreadsQuery,
  ) => Effect.Effect<OlderSettledThreadsListing, ProjectionStoreV2Error>;
  /**
   * Callers that combine the shell with other reads run this inside their own
   * transaction and the returned decode after it commits, so the shared
   * connection is not held while thousands of rows are converted.
   */
  readonly readShellSnapshot: (
    options?: ShellSnapshotOptions,
  ) => Effect.Effect<
    Effect.Effect<OrchestrationV2ThreadShellSnapshot, ProjectionStoreV2Error>,
    ProjectionStoreV2Error
  >;
  readonly getThreadShell: (
    threadId: ThreadId,
    options?: Pick<ShellSnapshotOptions, "includeInheritedItems">,
  ) => Effect.Effect<OrchestrationV2ThreadShell | null, ProjectionStoreV2Error>;
  /** The thread whose current guest share has this id. Scans thread rows; only redeem uses it. */
  readonly findGuestShareThreadId: (
    shareId: GuestShareId,
  ) => Effect.Effect<ThreadId | null, ProjectionStoreV2Error>;
  readonly getThread: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2AppThread, ProjectionStoreV2Error>;
  /** Like getThread, but a missing thread is null, so an expected miss is not an error span. */
  readonly findThread: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2AppThread | null, ProjectionStoreV2Error>;
  readonly findThreadLineage: (threadId: ThreadId) => Effect.Effect<
    {
      readonly id: ThreadId;
      readonly projectId: ProjectId;
      readonly createdAt: DateTime.Utc;
      readonly parentThreadId: ThreadId | null;
      readonly fork: { readonly threadId: ThreadId; readonly runId: RunId } | null;
    } | null,
    ProjectionStoreV2Error
  >;
  readonly getLimitRecoveryCandidates: (options: {
    readonly now: DateTime.Utc;
    readonly autoResume: boolean;
    readonly snooze: boolean;
  }) => Effect.Effect<ReadonlyArray<ProjectionLimitRecoveryCandidate>, ProjectionStoreV2Error>;
  /** Epoch ms of the next armed reset or snooze end after `now`, when a waiting thread becomes a candidate. */
  readonly getLimitRecoveryWakeAt: (
    now: DateTime.Utc,
  ) => Effect.Effect<number | null, ProjectionStoreV2Error>;
  readonly getSettlementCandidates: (
    threadId?: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ProjectionSettlementCandidate>, ProjectionStoreV2Error>;
  readonly getThreadsWithPullRequests: (
    threadId?: ThreadId,
    options?: { readonly includeArchived?: boolean },
  ) => Effect.Effect<ReadonlyArray<ProjectionThreadPullRequests>, ProjectionStoreV2Error>;
  /** Titles of the given threads that exist, archived ones included. */
  readonly getThreadLinkMetadata: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<Record<ThreadId, OrchestrationV2ThreadLinkMetadata>, ProjectionStoreV2Error>;
  readonly getThreadTitles: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<Record<ThreadId, string>, ProjectionStoreV2Error>;
  readonly getThreadWorktreePaths: (options?: {
    readonly includeArchived?: boolean;
  }) => Effect.Effect<
    ReadonlyArray<{ readonly threadId: ThreadId; readonly worktreePath: string }>,
    ProjectionStoreV2Error
  >;
  /**
   * Delegated tasks in a linked environment with work left for this one: no
   * result yet, or cancelled or stopped here without that stop reaching there,
   * including a Stop after the task had its result.
   */
  readonly getOpenRemoteDelegatedTasks: Effect.Effect<
    ReadonlyArray<{ readonly parentThreadId: ThreadId; readonly taskId: NodeId }>,
    ProjectionStoreV2Error
  >;
  readonly getTurnStartContext: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<
    Pick<
      OrchestrationV2ThreadProjection,
      | "thread"
      | "runs"
      | "attempts"
      | "nodes"
      | "subagents"
      | "providerSessions"
      | "providerThreads"
      | "providerTurns"
      | "messages"
      | "checkpointScopes"
      | "contextHandoffs"
      | "contextTransfers"
      | "turnItems"
    > & { readonly hasConversation: boolean },
    ProjectionStoreV2Error
  >;
  readonly getTurnStartHistory: (
    threadId: ThreadId,
    runIds?: ReadonlyArray<RunId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2TurnItem>, ProjectionStoreV2Error>;
  readonly getThreadProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationV2ThreadProjection, ProjectionStoreV2Error>;
  readonly getRuntimeRecoveryProjection: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionRuntimeRecoveryState, ProjectionStoreV2Error>;
  readonly getPendingNativeUserInputs: (
    threadId: ThreadId,
    providerTurnId: ProviderTurnId,
  ) => Effect.Effect<ProjectionPendingUserInputs, ProjectionStoreV2Error>;
  readonly getPlan: (
    threadId: ThreadId,
    planId: PlanId,
  ) => Effect.Effect<OrchestrationV2PlanArtifact | undefined, ProjectionStoreV2Error>;
  readonly hasUnpairedRunInterruptRequest: (
    threadId: ThreadId,
    requestId: TurnItemId,
    resultId: TurnItemId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  /** Whether Stop reached the run. Reads one index entry, however long the thread is. */
  readonly hasRunInterruptRequest: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  /** One run and node with the run's provider thread, active attempt and provider turn, read together. */
  readonly getRunProviderRecords: (
    threadId: ThreadId,
    runId: RunId,
    nodeId: NodeId,
  ) => Effect.Effect<
    ProjectionRecords<"runs" | "nodes" | "providerThreads" | "providerTurns" | "attempts">,
    ProjectionStoreV2Error
  >;
  /** `getRunProviderRecords` and the thread's cards of one type, read together. */
  readonly getRunCardRecords: (
    threadId: ThreadId,
    runId: RunId,
    nodeId: NodeId,
    cardType: "secret_request" | "link_request",
  ) => Effect.Effect<
    ProjectionRecords<
      "runs" | "nodes" | "providerThreads" | "providerTurns" | "attempts" | "turnItems"
    >,
    ProjectionStoreV2Error
  >;
  readonly isNodeStored: (
    node: OrchestrationV2ExecutionNode,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly getRuntimeRequest: (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) => Effect.Effect<
    OrchestrationV2ThreadProjection["runtimeRequests"][number] | undefined,
    ProjectionStoreV2Error
  >;
  readonly getProviderControlContext: (
    threadId: ThreadId,
    target: ProjectionProviderControlTarget,
  ) => Effect.Effect<ProjectionProviderControlContext, ProjectionStoreV2Error>;
  readonly getRunningTurnContext: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Pick<ProjectionProviderControlContext, "run" | "providerThread" | "providerTurn">,
    ProjectionStoreV2Error
  >;
  readonly getThreadProviderContext: (
    threadId: ThreadId,
    targetInstanceId?: ProviderInstanceId,
  ) => Effect.Effect<ProjectionThreadProviderContext, ProjectionStoreV2Error>;
  readonly getRuntimeResponseContext: (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
  ) => Effect.Effect<ProjectionRuntimeResponseContext, ProjectionStoreV2Error>;
  readonly getCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectionCheckpointContext, ProjectionStoreV2Error>;
  readonly getCheckpointCaptureContext: (
    threadId: ThreadId,
    target: { readonly runId: RunId; readonly scopeId: CheckpointScopeId },
  ) => Effect.Effect<ProjectionCheckpointCaptureContext, ProjectionStoreV2Error>;
  readonly getCheckpointRollbackContext: (
    threadId: ThreadId,
    target: {
      readonly providerThreadId: ProviderThreadId;
      readonly checkpointId: CheckpointId;
      readonly scopeId: CheckpointScopeId;
    },
  ) => Effect.Effect<ProjectionCheckpointRollbackContext, ProjectionStoreV2Error>;
  readonly getRunMessage: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<OrchestrationV2ConversationMessage | undefined, ProjectionStoreV2Error>;
  readonly getRun: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<OrchestrationV2Run | undefined, ProjectionStoreV2Error>;
  /**
   * One snapshot: the `windowSize` runs that ended last, unfinished runs, the runs of `taskIds` and
   * their wakes. `runsFloor` is set when older runs were left out; every run that ran after it is
   * in `runs`.
   */
  readonly getDelegatedChildControls: (
    threadId: ThreadId,
    input: { readonly taskIds: ReadonlyArray<NodeId>; readonly windowSize: number },
  ) => Effect.Effect<
    ProjectionRecords<"runs" | "messages" | "subagents" | "providerThreads"> & {
      readonly runsFloor: OrchestrationV2Run | undefined;
    },
    ProjectionStoreV2Error
  >;
  readonly canStartQueuedRun: (
    threadId: ThreadId,
  ) => Effect.Effect<boolean, ProjectionStoreV2Error>;
  readonly getHeldQueuedRuns: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Run>, ProjectionStoreV2Error>;
  readonly getRecoveryThreadIds: (
    kind: ProjectionRecoveryKind,
    projects?: {
      readonly include?: ReadonlyArray<string>;
      readonly exclude?: ReadonlyArray<string>;
    },
  ) => Effect.Effect<ReadonlyArray<ThreadId>, ProjectionStoreV2Error>;
  readonly getUnreadableThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ProjectionStoreV2Error
  >;
  readonly getThreadSnapshot: (threadId: ThreadId) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    ProjectionStoreV2Error
  >;
  /** Context handoffs come without `history` and `delivery`; no window reader uses them. */
  readonly getThreadSnapshotWindow: (
    threadId: ThreadId,
    options: RetainedWindowOptions & { readonly anchorThreadId?: ThreadId | undefined },
  ) => Effect.Effect<
    {
      readonly schemaVersion: number;
      readonly snapshotSequence: number;
      readonly projection: OrchestrationV2ThreadProjection;
    },
    ProjectionStoreV2Error
  >;
}

export class ProjectionStoreV2 extends Context.Service<ProjectionStoreV2, ProjectionStoreV2Shape>()(
  "t3/orchestration-v2/ProjectionStore/ProjectionStoreV2",
) {}

export const layer: Layer.Layer<ProjectionStoreV2, never, SqlClient.SqlClient> = Layer.effect(
  ProjectionStoreV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const sqlFragments = makeProjectionSqlFragments(sql);
    const { retainedWindowRows, getThreadAttachmentIds } = makeRetainedHistory(sql);
    const shellRows = makeShellRowQueries(sql);
    const shellQueries = makeShellQueries({
      sql,
      shellRows,
      schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
    });
    const threadListings = makeThreadListings({ sql, shellRows, shellQueries });
    const controlQueries = makeControlQueries({
      sql,
      liveNodesIndex: sqlFragments.liveNodesIndex,
      forkSourceThreadId: shellRows.forkSourceThreadId,
      nodesOwningProviderThreads: sqlFragments.nodesOwningProviderThreads,
    });
    const recoveryQueries = makeRecoveryQueries(
      sql,
      sqlFragments.liveNodesIndex,
      shellRows,
      shellQueries.pendingBackgroundDataByThreadId,
    );
    const checkpointQueries = makeCheckpointQueries({
      sql,
      getThread: controlQueries.getThread,
      nodesOwningProviderThreads: sqlFragments.nodesOwningProviderThreads,
    });
    const { readCanonicalProjection } = makeCanonicalProjection({
      sql,
      sqlFragments,
      retainedWindowRows,
      presentedShellRunId: shellRows.presentedShellRunId,
    });
    const threadSnapshots = makeThreadSnapshotQueries({
      sql,
      schemaVersion: ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
      retainedWindowRows,
      readCanonicalProjection,
    });
    const delegatedQueries = makeDelegatedQueries({
      sql,
      getThread: controlQueries.getThread,
      requireThread: controlQueries.requireThread,
      getThreadRecords: threadSnapshots.getThreadRecords,
      providerBatchState: ProviderBatchProjectionState,
    });
    const timelineIndex = makeTimelineIndex({
      sql,
      readThreadRecords: threadSnapshots.getThreadRecords,
      findThreadLineage: controlQueries.findThreadLineage,
    });
    const { searchThread, searchThreadStream } = yield* makeThreadFind((threadId) =>
      timelineIndex
        .readTimelineIndex(threadId, new Set())
        .pipe(Effect.map((index) => index.visible)),
    );
    const localTimeline = makeLocalTimeline({
      sql,
      timelineIndex,
      readThreadRecords: threadSnapshots.getThreadRecords,
    });
    const historyWindow = makeHistoryWindow({
      sql,
      localTimeline,
      readSnapshotTimelineIndex: timelineIndex.readSnapshotTimelineIndex,
      controlReadError,
    });
    const { apply } = makeSqliteEventApplier({
      sql,
      getThread: controlQueries.getThread,
      invalidateThread: timelineIndex.invalidateThread,
    });

    const readOnReader =
      <Args extends ReadonlyArray<unknown>, A, E, R>(
        method: (...args: Args) => Effect.Effect<A, E, R>,
      ) =>
      (...args: Args): Effect.Effect<A, E, R> =>
        method(...args).pipe(NodeSqliteClient.readOnly);

    return {
      apply,
      getAgentAwarenessSnapshot: readOnReader(threadListings.getAgentAwarenessSnapshot),
      getShellSnapshot: readOnReader(shellQueries.getShellSnapshot),
      getPullRequestSnapshot: readOnReader(threadSnapshots.getPullRequestSnapshot),
      listActiveSubagentThreadIds: readOnReader(threadListings.listActiveSubagentThreadIds),
      countThreads: readOnReader(threadListings.countThreads),
      listActiveShellIndex: readOnReader(threadListings.listActiveShellIndex),
      listActiveThreads: readOnReader(threadListings.listActiveThreads),
      readShellSnapshot: readOnReader(shellQueries.readShellSnapshot),
      listOlderSettledThreads: readOnReader(threadListings.listOlderSettledThreads),
      getThreadShell: readOnReader(shellQueries.getThreadShell),
      findGuestShareThreadId: readOnReader(threadListings.findGuestShareThreadId),
      getThread: readOnReader(controlQueries.getThread),
      findThread: readOnReader(controlQueries.findThread),
      findThreadLineage: readOnReader(controlQueries.findThreadLineage),
      getSettlementCandidates: readOnReader(recoveryQueries.getSettlementCandidates),
      getThreadsWithPullRequests: readOnReader(recoveryQueries.getThreadsWithPullRequests),
      getThreadTitles: readOnReader(threadListings.getThreadTitles),
      getThreadLinkMetadata: readOnReader(threadListings.getThreadLinkMetadata),
      getThreadWorktreePaths: readOnReader(recoveryQueries.getThreadWorktreePaths),
      getOpenRemoteDelegatedTasks: recoveryQueries.getOpenRemoteDelegatedTasks.pipe(
        NodeSqliteClient.readOnly,
      ),
      getThreadProjection: readOnReader(threadSnapshots.getThreadProjection),
      getTurnStartContext: readOnReader(delegatedQueries.getTurnStartContext),
      getTurnStartHistory: readOnReader(delegatedQueries.getTurnStartHistory),
      getRuntimeRecoveryProjection: readOnReader(controlQueries.getRuntimeRecoveryProjection),
      getRunningTurnContext: readOnReader(controlQueries.getRunningTurnContext),
      getThreadProviderContext: readOnReader(controlQueries.getThreadProviderContext),
      getRuntimeResponseContext: readOnReader(delegatedQueries.getRuntimeResponseContext),
      getCheckpointContext: readOnReader(checkpointQueries.getCheckpointContext),
      getCheckpointCaptureContext: readOnReader(checkpointQueries.getCheckpointCaptureContext),
      getCheckpointRollbackContext: readOnReader(checkpointQueries.getCheckpointRollbackContext),
      getRunMessage: readOnReader(delegatedQueries.getRunMessage),
      getDelegatedChildControls: readOnReader(delegatedQueries.getDelegatedChildControls),
      getRun: readOnReader(delegatedQueries.getRun),
      canStartQueuedRun: readOnReader(controlQueries.canStartQueuedRun),
      getHeldQueuedRuns: readOnReader(controlQueries.getHeldQueuedRuns),
      getPendingNativeUserInputs: readOnReader(delegatedQueries.getPendingNativeUserInputs),
      hasUnpairedRunInterruptRequest: readOnReader(controlQueries.hasUnpairedRunInterruptRequest),
      hasRunInterruptRequest: readOnReader(controlQueries.hasRunInterruptRequest),
      getRunProviderRecords: readOnReader(delegatedQueries.getRunProviderRecords),
      getRunCardRecords: readOnReader(delegatedQueries.getRunCardRecords),
      isNodeStored: readOnReader(delegatedQueries.isNodeStored),
      getMessageCount: readOnReader(delegatedQueries.getMessageCount),
      getTranscriptByteFloor: readOnReader(delegatedQueries.getTranscriptByteFloor),
      getSubagentCount: readOnReader(delegatedQueries.getSubagentCount),
      getRunCount: readOnReader(delegatedQueries.getRunCount),
      listAppOwnedChildThreadIds: readOnReader(delegatedQueries.listAppOwnedChildThreadIds),
      hasPendingDelegatedCompletion: readOnReader(delegatedQueries.hasPendingDelegatedCompletion),
      getNextTurnItemOrdinal: readOnReader(delegatedQueries.getNextTurnItemOrdinal),
      getTurnItem: readOnReader(delegatedQueries.getTurnItem),
      getMessagesById: readOnReader(historyWindow.getMessagesById),
      getThreadRecords: (threadId, fields, filter) =>
        threadSnapshots.getThreadRecords(threadId, fields, filter).pipe(NodeSqliteClient.readOnly),
      getRuntimeRequest: readOnReader(delegatedQueries.getRuntimeRequest),
      getPlan: readOnReader(delegatedQueries.getPlan),
      getProviderControlContext: readOnReader(controlQueries.getProviderControlContext),
      getLimitRecoveryCandidates: readOnReader(recoveryQueries.getLimitRecoveryCandidates),
      getLimitRecoveryWakeAt: readOnReader(recoveryQueries.getLimitRecoveryWakeAt),
      getRecoveryThreadIds: readOnReader(recoveryQueries.getRecoveryThreadIds),
      getUnreadableThreadIds: readOnReader(checkpointQueries.getUnreadableThreadIds),
      getThreadSnapshot: readOnReader(threadSnapshots.getThreadSnapshot),
      getThreadSnapshotWindow: readOnReader(threadSnapshots.getThreadSnapshotWindow),
      getTimelinePage: readOnReader(localTimeline.getTimelinePage),
      getThreadHistoryPage: readOnReader(historyWindow.getThreadHistoryPage),
      searchThread: readOnReader(searchThread),
      searchThreadStream,
      getThreadAttachmentIds: readOnReader(getThreadAttachmentIds),
    } satisfies ProjectionStoreV2Shape;
  }),
);
