import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import {
  CommandId,
  ForwardCompatibleUnion,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { ModelSelection } from "../provider/modelSelection.ts";
import { OrchestrationProjectShell } from "../../workspace/project/orchestrationProject.ts";
import { withRecordIdTable } from "./recordIds.ts";
import { ProviderInstanceId } from "../../protocol/identity/providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "../provider/providerPolicy.ts";
import { ThreadIssueLink } from "../../workspace/source-control/issue/issue.ts";
import {
  ThreadLinkedPullRequest,
  ThreadPullRequestLink,
} from "../../workspace/source-control/pull-request/threadPullRequest.ts";
import { StoredThreadTags } from "../threads/threadTags.ts";
import { ExecutionPendingBackgroundTask, ExecutionSubagent } from "../records/delegation.ts";
import {
  knownDomainEventTypes,
  ExecutionAppThreadJson,
  ExecutionCheckpointJson,
  ExecutionCheckpointScopeJson,
  ExecutionContextHandoffJson,
  ExecutionContextTransferJson,
  ExecutionConversationMessageJson,
  ExecutionDomainEvent,
  ExecutionNodeJson,
  ExecutionProviderSessionJson,
  ExecutionProviderThreadJson,
  ExecutionProviderTurnJson,
  ExecutionRunAttemptJson,
  ExecutionRunJson,
  ExecutionRuntimeRequestJson,
  ExecutionSubagentJson,
} from "../events/domainEvents.ts";
import {
  isListedThreadLineage,
  LenientThreadOpens,
  ExecutionAppThreadLineage,
  ExecutionContextTransfer,
  ExecutionCreationFields,
  ExecutionDelegatedFrom,
  ExecutionLastTitleRegeneration,
  ExecutionLimitRecovery,
  ExecutionLinkOrigin,
  ExecutionRunStatus,
  ExecutionWorkflowOrigin,
} from "../records/primitives.ts";
import {
  ExecutionContextHandoff,
  ExecutionNode,
  ExecutionProviderFailureClass,
  ExecutionProviderGoal,
  ExecutionProviderSession,
  ExecutionProviderThread,
  ExecutionProviderTurn,
  ExecutionRun,
  ExecutionRunAttempt,
  ExecutionRuntimeRequest,
} from "../records/runs.ts";
import {
  ExecutionAppThread,
  ExecutionThreadWorkspace,
  ExecutionCheckpoint,
  ExecutionCheckpointScope,
  ExecutionConversationMessage,
} from "../records/threads.ts";
import {
  isUnknownTurnItem,
  ExecutionProjectedTurnItem,
  ExecutionProjectedTurnItemJson,
  ExecutionTurnItem,
  ExecutionTurnItemJson,
  projectedTurnItemArray,
  turnItemArray,
} from "../records/timeline.ts";

export const ExecutionThreadProjection = Schema.Struct({
  thread: ExecutionAppThread,
  runs: Schema.Array(ExecutionRun),
  attempts: Schema.Array(ExecutionRunAttempt),
  nodes: Schema.Array(ExecutionNode),
  subagents: Schema.Array(ExecutionSubagent),
  providerSessions: Schema.Array(ExecutionProviderSession),
  providerThreads: Schema.Array(ExecutionProviderThread),
  providerTurns: Schema.Array(ExecutionProviderTurn),
  runtimeRequests: Schema.Array(ExecutionRuntimeRequest),
  messages: Schema.Array(ExecutionConversationMessage),
  turnItems: turnItemArray(ExecutionTurnItem),
  checkpointScopes: Schema.Array(ExecutionCheckpointScope),
  checkpoints: Schema.Array(ExecutionCheckpoint),
  contextHandoffs: Schema.Array(ExecutionContextHandoff),
  contextTransfers: Schema.Array(ExecutionContextTransfer),
  visibleTurnItems: projectedTurnItemArray(
    ExecutionProjectedTurnItem,
    ExecutionProjectedTurnItem.mapFields((fields) => ({
      ...fields,
      item: ForwardCompatibleUnion(ExecutionTurnItem.members, "type"),
    })),
  ),
  updatedAt: Schema.DateTimeUtc,
});
export type ExecutionThreadProjection = typeof ExecutionThreadProjection.Type;

export const ExecutionThreadTranscript = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  updatedAt: Schema.DateTimeUtc,
  items: Schema.Array(ExecutionProjectedTurnItem),
});
export type ExecutionThreadTranscript = typeof ExecutionThreadTranscript.Type;

export const ExecutionShellThreadStatus = Schema.Union([
  Schema.Literal("idle"),
  ExecutionRunStatus,
]);
export type ExecutionShellThreadStatus = typeof ExecutionShellThreadStatus.Type;

export const ExecutionPendingRuntimeRequestSummary = Schema.Struct({
  id: RuntimeRequestId,
  kind: ExecutionRuntimeRequest.fields.kind,
  createdAt: Schema.DateTimeUtc,
  /** False for async questions the run keeps working past. Absent from older servers. */
  blocking: Schema.optional(Schema.Boolean),
  /** Secret and link cards: only the user can answer them, never a coordinating agent. */
  userOnly: Schema.optional(Schema.Boolean),
});
export type ExecutionPendingRuntimeRequestSummary =
  typeof ExecutionPendingRuntimeRequestSummary.Type;

export const ExecutionLatestVisibleMessageSummary = Schema.Struct({
  id: MessageId,
  role: ExecutionConversationMessage.fields.role,
  text: Schema.String,
  updatedAt: Schema.DateTimeUtc,
});
export type ExecutionLatestVisibleMessageSummary = typeof ExecutionLatestVisibleMessageSummary.Type;

export const ExecutionThreadShell = Schema.Struct({
  ...ExecutionCreationFields,
  id: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  workspace: Schema.optional(ExecutionThreadWorkspace),
  title: Schema.String,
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
  lineage: ExecutionAppThreadLineage,
  forkedFrom: Schema.NullOr(ExecutionAppThread.fields.forkedFrom),
  queuePause: ExecutionAppThread.fields.queuePause,
  pausedQueuedCount: Schema.optionalKey(NonNegativeInt),
  activeProviderThreadId: Schema.NullOr(ProviderThreadId),
  linkOrigin: Schema.optional(ExecutionLinkOrigin),
  delegatedFrom: Schema.optional(ExecutionDelegatedFrom),
  workflowRun: Schema.optional(ExecutionWorkflowOrigin),
  latestRunId: Schema.NullOr(RunId),
  latestRunRequestedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  latestRunStartedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  latestRunCompletedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  latestRunStopRequested: Schema.optional(Schema.Boolean),
  /** The latest run answers a background-work progress wake, like a Monitor line, not a terminal one. Absent from older servers. */
  latestRunBackgroundWake: Schema.optional(Schema.Boolean),
  activeRunId: Schema.NullOr(RunId),
  activityRunStartedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  activityRunStatus: Schema.optional(
    Schema.NullOr(Schema.Literals(["preparing", "starting", "running", "waiting"])),
  ),
  blockedOnThreadWait: Schema.optional(Schema.Boolean),
  status: ExecutionShellThreadStatus,
  lastError: Schema.optional(Schema.NullOr(Schema.String)),
  lastErrorClass: Schema.optional(Schema.NullOr(ExecutionProviderFailureClass)),
  lastErrorCode: Schema.optional(Schema.NullOr(Schema.String)),
  usageLimitResetAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  pendingRuntimeRequest: Schema.NullOr(ExecutionPendingRuntimeRequestSummary),
  latestVisibleMessage: Schema.NullOr(ExecutionLatestVisibleMessageSummary),
  latestUserMessageAt: Schema.NullOr(Schema.DateTimeUtc),
  /** Excludes wakes and agent messages that advance latestUserMessageAt through the user role. */
  latestUserAuthoredMessageAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  pendingBackgroundTasks: Schema.optional(Schema.Array(ExecutionPendingBackgroundTask)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  providerInstanceHistory: Schema.optional(Schema.Array(ProviderInstanceId)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  goal: Schema.optional(Schema.NullOr(ExecutionProviderGoal)),
  itemCount: NonNegativeInt,
  visibleItemCount: NonNegativeInt,
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  archivedAt: Schema.NullOr(Schema.DateTimeUtc),
  settledOverride: Schema.NullOr(Schema.Literals(["settled", "active"])),
  settledAt: Schema.NullOr(Schema.DateTimeUtc),
  unsettledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  snoozedUntil: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  snoozedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  limitRecovery: Schema.optional(Schema.NullOr(ExecutionLimitRecovery)),
  pinnedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  autoSettleDisabledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  pinOrderKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  activeOrderKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  /** Absent on threads written before tags existed; read as empty. */
  tags: Schema.optional(StoredThreadTags),
  lastVisitedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtc)),
  opens: Schema.optional(LenientThreadOpens),
  titleRegeneration: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        requestId: CommandId,
        startedAt: Schema.DateTimeUtc,
      }),
    ),
  ),
  lastTitleRegeneration: Schema.optional(Schema.NullOr(ExecutionLastTitleRegeneration)),
  deletedAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type ExecutionThreadShell = typeof ExecutionThreadShell.Type;

const LIVE_SHELL_STATUSES: ReadonlySet<ExecutionShellThreadStatus> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

/**
 * A subagent child that can still need the user or hold its parent. Shells that omit idle children
 * keep these, so every reader of live child rows (pending requests, working parents, background
 * work) still finds them.
 */
export function isLiveSubagentShell(
  thread: Pick<
    ExecutionThreadShell,
    "activityRunStatus" | "status" | "pendingRuntimeRequest" | "pendingBackgroundTasks"
  >,
): boolean {
  return (
    (thread.activityRunStatus ?? null) !== null ||
    LIVE_SHELL_STATUSES.has(thread.status) ||
    thread.pendingRuntimeRequest !== null ||
    (thread.pendingBackgroundTasks?.length ?? 0) > 0
  );
}

/**
 * A settled top-level thread settled before `beforeMs`. Shells that omit older settled threads
 * count every such thread, so the server and clients share this one rule.
 */
export function isOlderSettledThreadShell(
  thread: Pick<ExecutionThreadShell, "lineage" | "settledOverride" | "settledAt">,
  beforeMs: number,
): boolean {
  return (
    isListedThreadLineage(thread.lineage) &&
    thread.settledOverride === "settled" &&
    thread.settledAt !== null &&
    DateTime.toEpochMillis(thread.settledAt) < beforeMs
  );
}

export const ExecutionOlderSettledCount = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  count: NonNegativeInt,
});
export type ExecutionOlderSettledCount = typeof ExecutionOlderSettledCount.Type;

/**
 * Snapshots that leave out older settled threads (`omitOlderSettled`) name the cut and count, per
 * project, every thread `isOlderSettledThreadShell` matches, sent or not. `asOfSequence` is the
 * snapshot's own sequence: the counts are exact until a later change.
 */
export const ExecutionOlderSettledThreads = Schema.Struct({
  before: IsoDateTime,
  asOfSequence: NonNegativeInt,
  counts: Schema.Array(ExecutionOlderSettledCount),
});
export type ExecutionOlderSettledThreads = typeof ExecutionOlderSettledThreads.Type;

// The active stream never includes archives. Those use the separate archive query.
export const ExecutionShellSnapshot = Schema.Struct({
  schemaVersion: PositiveInt,
  snapshotSequence: NonNegativeInt,
  threads: Schema.Array(ExecutionThreadShell),
  projects: Schema.Array(OrchestrationProjectShell),
  olderSettled: Schema.optionalKey(ExecutionOlderSettledThreads),
});
export type ExecutionShellSnapshot = typeof ExecutionShellSnapshot.Type;

/** The HTTP shell snapshot. `projectIdentities` names its repository identities; see `knownProjectIdentities`. */
export const ExecutionShellHttpSnapshot = Schema.Struct({
  ...ExecutionShellSnapshot.fields,
  projectIdentities: Schema.optionalKey(Schema.String),
});
export type ExecutionShellHttpSnapshot = typeof ExecutionShellHttpSnapshot.Type;

/**
 * The HTTP shell route's answer to `resumeFrom` when the socket can replay from that cursor:
 * the client keeps its rows and subscribes from the cursor.
 */
export const ExecutionShellResumable = Schema.Struct({
  resumable: Schema.Literal(true),
});
export type ExecutionShellResumable = typeof ExecutionShellResumable.Type;

export const ExecutionShellStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("synchronized"),
  }),
  /**
   * The only item of a resume the server cannot replay when the client asked for
   * `httpSnapshotFallback`: load the HTTP snapshot and subscribe again from its cursor.
   */
  Schema.Struct({
    kind: Schema.Literal("snapshot-required"),
  }),
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: ExecutionShellSnapshot,
    resolvedRepositoryIdentityRoots: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    kind: Schema.Literal("project.updated"),
    sequence: NonNegativeInt,
    project: OrchestrationProjectShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("project.removed"),
    sequence: NonNegativeInt,
    projectId: ProjectId,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread.updated"),
    sequence: NonNegativeInt,
    location: Schema.Literals(["active", "archive"]),
    thread: ExecutionThreadShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread.removed"),
    sequence: NonNegativeInt,
    location: Schema.Literals(["active", "archive"]),
    threadId: ThreadId,
  }),
]);
export type ExecutionShellStreamItem = typeof ExecutionShellStreamItem.Type;

export const ExecutionThreadProjectionJson = ExecutionThreadProjection.mapFields((fields) => ({
  ...fields,
  thread: ExecutionAppThreadJson,
  runs: Schema.Array(ExecutionRunJson),
  attempts: Schema.Array(ExecutionRunAttemptJson),
  nodes: Schema.Array(ExecutionNodeJson),
  subagents: Schema.Array(ExecutionSubagentJson),
  providerSessions: Schema.Array(ExecutionProviderSessionJson),
  providerThreads: Schema.Array(ExecutionProviderThreadJson),
  providerTurns: Schema.Array(ExecutionProviderTurnJson),
  runtimeRequests: Schema.Array(ExecutionRuntimeRequestJson),
  messages: Schema.Array(ExecutionConversationMessageJson),
  turnItems: turnItemArray(ExecutionTurnItemJson),
  checkpointScopes: Schema.Array(ExecutionCheckpointScopeJson),
  checkpoints: Schema.Array(ExecutionCheckpointJson),
  contextHandoffs: Schema.Array(ExecutionContextHandoffJson),
  contextTransfers: Schema.Array(ExecutionContextTransferJson),
  visibleTurnItems: projectedTurnItemArray(
    ExecutionProjectedTurnItemJson,
    ExecutionProjectedTurnItemJson.mapFields((fields) => ({
      ...fields,
      item: ForwardCompatibleUnion(ExecutionTurnItemJson.members, "type"),
    })),
  ),
  updatedAt: Schema.DateTimeUtcFromString,
}));
export type ExecutionThreadProjectionJson = typeof ExecutionThreadProjectionJson.Type;

export const ExecutionPendingRuntimeRequestSummaryJson =
  ExecutionPendingRuntimeRequestSummary.mapFields((fields) => ({
    ...fields,
    createdAt: Schema.DateTimeUtcFromString,
  }));
export type ExecutionPendingRuntimeRequestSummaryJson =
  typeof ExecutionPendingRuntimeRequestSummaryJson.Type;

export const ExecutionLatestVisibleMessageSummaryJson =
  ExecutionLatestVisibleMessageSummary.mapFields((fields) => ({
    ...fields,
    updatedAt: Schema.DateTimeUtcFromString,
  }));
export type ExecutionLatestVisibleMessageSummaryJson =
  typeof ExecutionLatestVisibleMessageSummaryJson.Type;

export const ExecutionThreadShellJson = ExecutionThreadShell.mapFields((fields) => ({
  ...fields,
  latestRunRequestedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  latestRunStartedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  latestRunCompletedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  activityRunStartedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  pendingRuntimeRequest: Schema.NullOr(ExecutionPendingRuntimeRequestSummaryJson),
  latestVisibleMessage: Schema.NullOr(ExecutionLatestVisibleMessageSummaryJson),
  latestUserMessageAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  latestUserAuthoredMessageAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
  archivedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  settledAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  unsettledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  snoozedUntil: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  snoozedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  pinnedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  autoSettleDisabledAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  lastVisitedAt: Schema.optional(Schema.NullOr(Schema.DateTimeUtcFromString)),
  titleRegeneration: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        requestId: CommandId,
        startedAt: Schema.DateTimeUtcFromString,
      }),
    ),
  ),
  lastTitleRegeneration: Schema.optional(
    Schema.NullOr(
      ExecutionLastTitleRegeneration.mapFields((fields) => ({
        ...fields,
        completedAt: Schema.DateTimeUtcFromString,
      })),
    ),
  ),
  deletedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
}));
export type ExecutionThreadShellJson = typeof ExecutionThreadShellJson.Type;

export const ExecutionShellSnapshotJson = ExecutionShellSnapshot.mapFields((fields) => ({
  ...fields,
  threads: Schema.Array(ExecutionThreadShellJson),
}));
export type ExecutionShellSnapshotJson = typeof ExecutionShellSnapshotJson.Type;

export const ExecutionArchivedShellSnapshot = Schema.Struct({
  schemaVersion: PositiveInt,
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProjectShell),
  threads: Schema.Array(ExecutionThreadShell),
});
export type ExecutionArchivedShellSnapshot = typeof ExecutionArchivedShellSnapshot.Type;

export const ExecutionThreadLaunchResult = Schema.Struct({
  threadId: ThreadId,
  resumed: Schema.Boolean,
  /** Present when the launch committed an initial message. */
  sequence: Schema.optionalKey(NonNegativeInt),
});
export type ExecutionThreadLaunchResult = typeof ExecutionThreadLaunchResult.Type;

/**
 * The active threads that share the requested thread's `lineage.rootThreadId`: the root, its
 * forks, and their whole subagent trees, in any run state. An unknown thread has an empty family;
 * a deleted one still names its root.
 */
export const ExecutionThreadFamily = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  threads: Schema.Array(ExecutionThreadShell),
});
export type ExecutionThreadFamily = typeof ExecutionThreadFamily.Type;

/** Where a page of older settled threads starts: below this settle time, then after this id. */
export const ExecutionOlderSettledCursor = Schema.Struct({
  settledAt: IsoDateTime,
  threadId: Schema.optionalKey(ThreadId),
});
export type ExecutionOlderSettledCursor = typeof ExecutionOlderSettledCursor.Type;

/**
 * Older settled threads below the cursor, newest settle first (`settledAt` desc, then id asc). A
 * `limit: 0` read fills `counts` instead: the older settled threads below the cursor per project,
 * as `ExecutionOlderSettledThreads.counts` count them. A cursor without an id is strict.
 */
export const ExecutionOlderSettledThreadsPage = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  threads: Schema.Array(ExecutionThreadShell),
  counts: Schema.Array(ExecutionOlderSettledCount),
});
export type ExecutionOlderSettledThreadsPage = typeof ExecutionOlderSettledThreadsPage.Type;

/**
 * Server-side only: set it on a response for a client that opted in, and the
 * `withRecordIdTable` codec sends that response with an ID table.
 */
const IdTableMarker = Schema.optionalKey(Schema.Literal(true));

export const ExecutionThreadDetailSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projection: ExecutionThreadProjection,
  /** With hasMoreHistory/cursor, this projection is a bounded window, not a complete timeline. */
  historyCursor: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  hasMoreHistory: Schema.optionalKey(Schema.Boolean),
  latestLocalTurnOrdinal: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
});
export type ExecutionThreadDetailSnapshot = typeof ExecutionThreadDetailSnapshot.Type;

/** Keep historyCursor opaque; resume events with afterSequence = snapshotSequence. */
export const ExecutionThreadBoundedSnapshot = withRecordIdTable(
  Schema.Struct({
    snapshotSequence: NonNegativeInt,
    projection: ExecutionThreadProjection,
    historyCursor: Schema.NullOr(TrimmedNonEmptyString),
    hasMoreHistory: Schema.Boolean,
    latestLocalTurnOrdinal: Schema.NullOr(NonNegativeInt),
    /**
     * Set only for clients that opted in: `projection.turnItems` omits the items
     * of local visible rows, which lead the full list. Clients must restore them
     * with `boundedSnapshotProjection` before using the projection.
     */
    turnItemsOmitLocalVisible: Schema.optionalKey(Schema.Literal(true)),
    idTable: IdTableMarker,
  }),
  () => "projection",
);
export type ExecutionThreadBoundedSnapshot = typeof ExecutionThreadBoundedSnapshot.Type;

export const ExecutionThreadHistoryPage = withRecordIdTable(
  Schema.Struct({
    snapshotSequence: NonNegativeInt,
    items: projectedTurnItemArray(
      ExecutionProjectedTurnItem,
      ExecutionProjectedTurnItem.mapFields((fields) => ({
        ...fields,
        item: ForwardCompatibleUnion(ExecutionTurnItem.members, "type"),
      })),
    ),
    nextCursor: Schema.NullOr(TrimmedNonEmptyString),
    hasMoreHistory: Schema.Boolean,
    /** Records of the page's subagent items, which a bounded snapshot can omit. */
    subagents: Schema.optionalKey(Schema.Array(ExecutionSubagent)),
    idTable: IdTableMarker,
  }),
  () => null,
);
export type ExecutionThreadHistoryPage = typeof ExecutionThreadHistoryPage.Type;

// Skip unknown event or turn-item types while advancing the resume cursor.
const ExecutionUnknownThreadStreamEvent = Schema.Struct({
  kind: Schema.Literal("event"),
  sequence: NonNegativeInt,
  event: Schema.Struct({
    type: Schema.String,
    payload: Schema.optional(Schema.Unknown),
  }).check(
    Schema.makeFilter(
      (event) =>
        !knownDomainEventTypes.has(event.type) ||
        (event.type === "turn-item.updated" && isUnknownTurnItem(event.payload)) ||
        "A known event type must decode in full.",
    ),
  ),
}).pipe(
  Schema.decodeTo(
    Schema.Struct({
      kind: Schema.Literal("unknown-event"),
      sequence: NonNegativeInt,
      eventType: Schema.String,
    }),
    {
      decode: SchemaGetter.transform((item) => ({
        kind: "unknown-event" as const,
        sequence: item.sequence,
        eventType: item.event.type,
      })),
      encode: SchemaGetter.forbidden(() => "Servers never send unknown thread events."),
    },
  ),
);

export const ExecutionThreadStreamItem = withRecordIdTable(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("synchronized"),
    }),
    Schema.Struct({
      kind: Schema.Literal("snapshot"),
      snapshotSequence: NonNegativeInt,
      projection: ExecutionThreadProjection,
      historyCursor: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
      hasMoreHistory: Schema.optionalKey(Schema.Boolean),
      latestLocalTurnOrdinal: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
      turnItemsOmitLocalVisible: Schema.optionalKey(Schema.Literal(true)),
      idTable: IdTableMarker,
    }),
    Schema.Struct({
      kind: Schema.Literal("event"),
      sequence: NonNegativeInt,
      event: ExecutionDomainEvent,
    }),
    ExecutionUnknownThreadStreamEvent,
  ]),
  (item) => (item.kind === "snapshot" ? "projection" : undefined),
);
export type ExecutionThreadStreamItem = typeof ExecutionThreadStreamItem.Type;
