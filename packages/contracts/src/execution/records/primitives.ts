import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaGetter from "effect/SchemaGetter";

import { AuthMcpClientAccess } from "../../access/session/auth.ts";
import {
  CheckpointId,
  CommandId,
  ContextHandoffId,
  ContextTransferId,
  EnvironmentId,
  IsoDateTime,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../../protocol/identity/baseSchemas.ts";
import { PROJECT_TRACKED_FOLDERS_MAX } from "../../workspace/project/project.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
} from "../../protocol/identity/providerInstance.ts";
import { ThreadPullRequestKey } from "../../workspace/source-control/pull-request/threadPullRequest.ts";
import { ThreadTitleRegenerationOutcome } from "../threads/threadTitle.ts";

export const ExecutionActor = Schema.Literals(["user", "agent", "system"]);
export type ExecutionActor = typeof ExecutionActor.Type;

export const ExecutionCreationSource = Schema.Literals([
  "web",
  "mobile",
  "mcp",
  "provider",
  "server",
]);
export type ExecutionCreationSource = typeof ExecutionCreationSource.Type;

export const ExecutionCreationFields = {
  createdBy: ExecutionActor,
  creationSource: ExecutionCreationSource,
} as const;

/**
 * The linked environment whose agent started this work here: the MCP client
 * session it signed in with, that session's label, and the access it was
 * paired with. Set when the thread is created and never changed; work derived
 * from it carries the same origin.
 */
export const ExecutionLinkOrigin = Schema.Struct({
  sessionId: TrimmedNonEmptyString,
  label: Schema.String,
  access: Schema.optional(AuthMcpClientAccess),
});
export type ExecutionLinkOrigin = typeof ExecutionLinkOrigin.Type;

/**
 * Work from a link paired below full access may change only work from the same
 * link. A full-access link's agents already run as this environment's user,
 * so fencing T3's own tools would stop nothing they could not do anyway. An
 * origin stamped before access was recorded stays fenced.
 */
export const linkOriginIsFenced = (origin: ExecutionLinkOrigin) => origin.access !== "full-access";

/**
 * The thread in a linked environment that delegated this one, when it did:
 * this thread is that parent's subagent, run here instead of there.
 */
export const ExecutionDelegatedFrom = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
});
export type ExecutionDelegatedFrom = typeof ExecutionDelegatedFrom.Type;

/**
 * The thread in a linked environment whose agent sent this message here, and its title
 * then, for a client that cannot reach that environment. `senderThreadId` names only a
 * thread in this environment.
 */
export const ExecutionLinkedSender = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
});
export type ExecutionLinkedSender = typeof ExecutionLinkedSender.Type;

/**
 * The workflow run a thread is an agent step of, with the step's name. `environmentId` is where
 * the run lives, which is another environment for a step that runs through a link.
 */
export const ExecutionWorkflowOrigin = Schema.Struct({
  environmentId: EnvironmentId,
  runId: TrimmedNonEmptyString,
  workflow: TrimmedNonEmptyString,
  step: TrimmedNonEmptyString,
});
export type ExecutionWorkflowOrigin = typeof ExecutionWorkflowOrigin.Type;

export const ExecutionNativeRefStrength = Schema.Literals(["strong", "weak", "none"]);
export type ExecutionNativeRefStrength = typeof ExecutionNativeRefStrength.Type;

export const ExecutionProviderRef = Schema.Struct({
  driver: ProviderDriverKind,
  nativeId: Schema.NullOr(TrimmedNonEmptyString),
  strength: ExecutionNativeRefStrength,
  fingerprint: Schema.optional(TrimmedNonEmptyString),
  ordinal: Schema.optional(NonNegativeInt),
});
export type ExecutionProviderRef = typeof ExecutionProviderRef.Type;

export const ExecutionAppThreadLineage = Schema.Struct({
  parentThreadId: Schema.NullOr(ThreadId),
  relationshipToParent: Schema.NullOr(Schema.Literals(["fork", "subagent"])),
  rootThreadId: ThreadId,
  sideChat: Schema.optional(Schema.Boolean),
  /** An agent step of a workflow run, which the thread's `workflowRun` names. */
  workflowStep: Schema.optional(Schema.Boolean),
});
export type ExecutionAppThreadLineage = typeof ExecutionAppThreadLineage.Type;

/**
 * Subagents and side chats live inside their parent's view, and a workflow run's agent steps
 * inside the run's, never in thread lists.
 */
export const isListedThreadLineage = (lineage: ExecutionAppThreadLineage): boolean =>
  lineage.relationshipToParent !== "subagent" &&
  lineage.sideChat !== true &&
  lineage.workflowStep !== true;

export const ExecutionContextTransferType = Schema.Literals([
  "fork",
  "provider_handoff",
  "merge_back",
  "subagent_spawn",
  "subagent_result",
]);
export type ExecutionContextTransferType = typeof ExecutionContextTransferType.Type;

export const ExecutionContextSourcePoint = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.optional(RunId),
  checkpointId: Schema.optional(CheckpointId),
  turnItemId: Schema.optional(TurnItemId),
  providerThreadRef: Schema.optional(ExecutionProviderRef),
  providerTurnRef: Schema.optional(ExecutionProviderRef),
});
export type ExecutionContextSourcePoint = typeof ExecutionContextSourcePoint.Type;

export const ExecutionThreadForkSourcePoint = Schema.Union([
  Schema.Struct({ type: Schema.Literal("latest_stable") }),
  Schema.Struct({ type: Schema.Literal("run"), runId: RunId }),
  Schema.Struct({ type: Schema.Literal("checkpoint"), checkpointId: CheckpointId }),
]);
export type ExecutionThreadForkSourcePoint = typeof ExecutionThreadForkSourcePoint.Type;

export const ExecutionContextTransferResolution = Schema.Union([
  Schema.Struct({
    strategy: Schema.Literal("native_fork"),
    providerThreadRef: ExecutionProviderRef,
  }),
  Schema.Struct({
    strategy: Schema.Literal("portable_context"),
    contextHandoffId: ContextHandoffId,
  }),
  Schema.Struct({
    strategy: Schema.Literal("delta_context"),
    contextHandoffId: ContextHandoffId,
  }),
  Schema.Struct({
    strategy: Schema.Literal("fork_delta_context"),
    contextHandoffId: ContextHandoffId,
  }),
  Schema.Struct({
    strategy: Schema.Literal("checkpoint_context"),
    contextHandoffId: ContextHandoffId,
  }),
]);
export type ExecutionContextTransferResolution = typeof ExecutionContextTransferResolution.Type;

/** Independent, partial estimates for text in the actual most recent provider request.
 * Not a partition of the live context window or of a turn's cumulative bill. */
export const ProviderRequestComposition = Schema.Struct({
  basis: Schema.Literal("provider_payload"),
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  estimatedTokens: Schema.Struct({
    system: Schema.optional(NonNegativeInt),
    toolDefinitions: Schema.optional(NonNegativeInt),
    files: Schema.optional(NonNegativeInt),
    toolResults: Schema.optional(NonNegativeInt),
    summary: Schema.optional(NonNegativeInt),
    messages: Schema.optional(NonNegativeInt),
    unknown: Schema.optional(NonNegativeInt),
  }),
  reportedInputTokens: Schema.optional(NonNegativeInt),
  /** Cache reads are a subset of reportedInputTokens, not another category. */
  cachedInputTokens: Schema.optional(NonNegativeInt),
});
export type ProviderRequestComposition = typeof ProviderRequestComposition.Type;

export const ExecutionProviderTurnTokenUsage = Schema.Struct({
  lastRequest: Schema.optional(ProviderRequestComposition),
  usedTokens: NonNegativeInt,
  maxTokens: Schema.optional(Schema.NullOr(NonNegativeInt)),
  inputTokens: Schema.optional(NonNegativeInt),
  cachedInputTokens: Schema.optional(NonNegativeInt),
  outputTokens: Schema.optional(NonNegativeInt),
  reasoningOutputTokens: Schema.optional(NonNegativeInt),
  promptCacheTtlMs: Schema.optional(PositiveInt),
  autoCompactThreshold: Schema.optional(PositiveInt),
  promptCacheExpiresAt: Schema.optional(Schema.String),
  updatedAt: Schema.String,
});
export type ExecutionProviderTurnTokenUsage = typeof ExecutionProviderTurnTokenUsage.Type;

export const ExecutionContextTransfer = Schema.Struct({
  id: ContextTransferId,
  type: ExecutionContextTransferType,
  sourceThreadId: ThreadId,
  targetThreadId: ThreadId,
  sourcePoint: ExecutionContextSourcePoint,
  basePoint: Schema.NullOr(ExecutionContextSourcePoint),
  sourceProviderInstanceId: Schema.NullOr(ProviderInstanceId),
  sourceTokenUsage: Schema.optional(ExecutionProviderTurnTokenUsage),
  targetProviderInstanceId: Schema.NullOr(ProviderInstanceId),
  targetRunId: Schema.NullOr(RunId),
  status: Schema.Literals([
    "pending",
    "resolved_native",
    "resolved_portable",
    "failed",
    "consumed",
    "superseded",
  ]),
  resolution: Schema.NullOr(ExecutionContextTransferResolution),
  createdBy: ExecutionActor,
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.DateTimeUtc,
  updatedAt: Schema.DateTimeUtc,
  consumedAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type ExecutionContextTransfer = typeof ExecutionContextTransfer.Type;

export const ExecutionSessionCapabilities = Schema.Struct({
  supportsModelSwitchInSession: Schema.Boolean,
  supportsProviderSwitchingViaHandoff: Schema.Boolean,
  supportsRuntimeModeSwitchInSession: Schema.Boolean,
  pendingRequestsSurviveRestart: Schema.Boolean,
});
export type ExecutionSessionCapabilities = typeof ExecutionSessionCapabilities.Type;

export const ExecutionThreadCapabilities = Schema.Struct({
  canRollbackThread: Schema.Boolean,
  canForkThread: Schema.Boolean,
  canForkFromTurn: Schema.Boolean,
  // Fork from a completed turn while a later turn in the source is still running.
  canForkWhileSourceRunning: Schema.optional(Schema.Boolean),
});
export type ExecutionThreadCapabilities = typeof ExecutionThreadCapabilities.Type;

export const ExecutionTurnCapabilities = Schema.Struct({
  supportsNativeGoals: Schema.optional(Schema.Boolean),
  exposesNativeTurnId: Schema.Boolean,
  supportsInterrupt: Schema.Boolean,
  supportsActiveSteering: Schema.Boolean,
  // Some native steering mechanisms cancel pending tools before consuming the message.
  activeSteeringInterruptsTools: Schema.optional(Schema.Boolean),
  // Text-only steering cannot accept attachments.
  activeSteeringAcceptsAttachments: Schema.optional(Schema.Boolean),
  // Only where a steer leaves a running automatic compaction intact; otherwise clients queue.
  activeSteeringDuringCompaction: Schema.optional(Schema.Boolean),
  supportsQueuedMessages: Schema.Boolean,
});
export type ExecutionTurnCapabilities = typeof ExecutionTurnCapabilities.Type;

export const ExecutionPlanningCapabilities = Schema.Struct({
  supportsStructuredQuestions: Schema.Boolean,
});
export type ExecutionPlanningCapabilities = typeof ExecutionPlanningCapabilities.Type;

export const ExecutionContextCapabilities = Schema.Struct({
  acceptsSyntheticUserContext: Schema.Boolean,
  canConsumeHandoffSummaries: Schema.Boolean,
  supportsDeltaHandoff: Schema.Boolean,
  supportsFullThreadHandoff: Schema.Boolean,
});
export type ExecutionContextCapabilities = typeof ExecutionContextCapabilities.Type;

export const ExecutionCheckpointCapabilities = Schema.Struct({
  providerCanRollbackConversation: Schema.Boolean,
  providerRollbackReturnsSnapshot: Schema.Boolean,
});
export type ExecutionCheckpointCapabilities = typeof ExecutionCheckpointCapabilities.Type;

export const ExecutionRuntimePolicyCapabilities = Schema.Struct({
  enforcement: Schema.Literals(["native", "client-boundary"]),
});
export type ExecutionRuntimePolicyCapabilities = typeof ExecutionRuntimePolicyCapabilities.Type;

export const ExecutionIdentityCapabilities = Schema.Struct({
  nativeThreadIds: ExecutionNativeRefStrength,
});
export type ExecutionIdentityCapabilities = typeof ExecutionIdentityCapabilities.Type;

export const ExecutionProviderCapabilities = Schema.Struct({
  sessions: ExecutionSessionCapabilities,
  threads: ExecutionThreadCapabilities,
  turns: ExecutionTurnCapabilities,
  planning: ExecutionPlanningCapabilities,
  context: ExecutionContextCapabilities,
  checkpointing: ExecutionCheckpointCapabilities,
  identity: ExecutionIdentityCapabilities,
  // Replay defaults old events to the weaker client-boundary guarantee.
  runtimePolicy: ExecutionRuntimePolicyCapabilities.pipe(
    Schema.withDecodingDefault(Effect.succeed({ enforcement: "client-boundary" as const })),
  ),
});
export type ExecutionProviderCapabilities = typeof ExecutionProviderCapabilities.Type;

export const ExecutionLimitRecovery = Schema.Struct({
  requestId: Schema.optional(CommandId),
  runId: RunId,
  resetAt: IsoDateTime,
  autoResume: Schema.Boolean,
  snooze: Schema.optional(Schema.Boolean),
});
export type ExecutionLimitRecovery = typeof ExecutionLimitRecovery.Type;

export const ExecutionLimitRecoveryUpdate = Schema.Struct({
  runId: RunId,
  resetAt: IsoDateTime,
  autoResume: Schema.optional(Schema.Boolean),
  snooze: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (update) =>
      update.autoResume !== undefined ||
      update.snooze !== undefined ||
      "A recovery update must include autoResume or snooze.",
  ),
);
export type ExecutionLimitRecoveryUpdate = typeof ExecutionLimitRecoveryUpdate.Type;

/**
 * `score` is an open count that halves every two weeks, as of `openedAt`.
 * `picks` stores lowercase palette queries, newest first.
 * Times are epoch milliseconds for ranking arithmetic.
 */
export const ExecutionThreadOpens = Schema.Struct({
  openedAt: Schema.Finite,
  score: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  picks: Schema.Array(
    Schema.Struct({ query: Schema.String.check(Schema.isMaxLength(32)), at: Schema.Finite }),
  ).check(Schema.isMaxLength(3)),
});
export type ExecutionThreadOpens = typeof ExecutionThreadOpens.Type;

// Open stats only rank search results, so a value this build cannot read (an
// older or newer shape) becomes null instead of failing the whole thread.
export const LenientThreadOpens = Schema.NullOr(ExecutionThreadOpens).pipe(
  Schema.catchDecoding(() => Effect.succeedSome(null)),
);

export const ExecutionLastTitleRegeneration = Schema.Struct({
  ...ThreadTitleRegenerationOutcome.fields,
  requestId: CommandId,
  completedAt: Schema.DateTimeUtc,
});

export const ExecutionRunStatus = Schema.Literals([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);
export type ExecutionRunStatus = typeof ExecutionRunStatus.Type;

export const ExecutionThreadLaunchWorkspaceStrategy = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("root"),
    branch: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("existing_worktree"),
    worktreePath: TrimmedNonEmptyString,
    branch: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("worktree"),
    baseRef: TrimmedNonEmptyString,
    branch: Schema.optional(TrimmedNonEmptyString),
    startFromOrigin: Schema.optional(Schema.Boolean),
    repositories: Schema.optional(
      Schema.Array(Schema.Struct({ path: TrimmedNonEmptyString }))
        .check(Schema.isMaxLength(PROJECT_TRACKED_FOLDERS_MAX))
        .annotate({
          description: "Tracked Git folders to give a worktree. Default: all, or none above 8.",
        }),
    ),
  }),
]);
export type ExecutionThreadLaunchWorkspaceStrategy =
  typeof ExecutionThreadLaunchWorkspaceStrategy.Type;

export const EXECUTION_WORKSPACE_PREPARATION_FAILURE_CODE = "workspace_preparation_failed";

/**
 * Wire-only, on thread subscriptions and HTTP requests with `dedupeBodies=1`: the field
 * was blanked because an earlier record on the same response or stream holds the same value.
 * Restore with `@exodus/shared/executionDedupedBodies`; never store or forward a marked
 * value. Clients restore only these fields, so blanking another field needs a new opt-in.
 */
export const DedupedBodyMarker = Schema.optionalKey(Schema.Literal(true));

function encodedKind(member: Schema.Top): string {
  const encoded = SchemaAST.toEncoded(member.ast);
  const kind = SchemaAST.isObjects(encoded)
    ? encoded.propertySignatures.find((property) => property.name === "kind")?.type
    : undefined;
  if (kind !== undefined && SchemaAST.isLiteral(kind) && typeof kind.literal === "string") {
    return kind.literal;
  }
  throw new Error("Each member of a kind union needs a literal string `kind`.");
}

export function kindUnionWithFallback<
  const Members extends ReadonlyArray<Schema.Top & { readonly Encoded: { readonly kind: string } }>,
  Unknown extends Schema.Top,
>(
  members: Members,
  unknown: (kind: Schema.optional<Schema.String>) => Unknown,
  fallback: (value: Unknown["Type"]) => Schema.Union<Members>["Encoded"],
) {
  const knownKinds: ReadonlySet<string> = new Set(members.map(encodedKind));
  const unknownKind = unknown(
    Schema.optional(
      Schema.String.check(
        Schema.makeFilter(
          (kind: string) => !knownKinds.has(kind) || "A known kind must decode in full.",
        ),
      ),
    ),
  ).pipe(
    Schema.decodeTo(Schema.Union(members), {
      decode: SchemaGetter.transform(fallback),
      encode: SchemaGetter.forbidden(() => "Unknown kinds are decode-only."),
    }),
  );
  return Schema.Union([...members, unknownKind]);
}

const SubagentNotificationSource = Schema.Struct({
  kind: Schema.Literal("subagent"),
  childThreadId: Schema.optional(ThreadId),
});
const CommandNotificationSource = Schema.Struct({ kind: Schema.Literal("command") });
const ExecutionNotificationOutcome = Schema.Literals([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "updated",
  "unknown",
]);
/** One pull request's part of a wake, which stands alone once the others are outdated. */
export const PullRequestWakeSection = Schema.Struct({
  text: Schema.String,
  outcome: ExecutionNotificationOutcome,
  summary: TrimmedNonEmptyString,
});
const MonitorPullRequestStamp = Schema.Struct({
  ...ThreadPullRequestKey.fields,
  watchStartedAt: IsoDateTime,
  /** Null when the wake is not about one head, so a newer push does not outdate it. */
  headSha: Schema.NullOr(TrimmedNonEmptyString),
  watchEnded: Schema.optional(Schema.Boolean),
  /** Set on a wake covering several pull requests. */
  section: Schema.optional(PullRequestWakeSection),
});

/** Encode legacy background_command/background_task shapes first so older clients accept command/subagent sources. */
export const ExecutionNotificationSource = kindUnionWithFallback(
  [
    Schema.Struct({
      kind: Schema.Literal("delegated_task"),
      taskIds: Schema.Array(NodeId),
      childThreadId: Schema.optional(ThreadId),
    }),
    Schema.Struct({
      kind: Schema.Literal("background_task"),
      work: Schema.Literal("subagent"),
      childThreadId: Schema.optional(ThreadId),
    }).pipe(
      Schema.decodeTo(Schema.toType(SubagentNotificationSource), {
        decode: SchemaGetter.transform(({ childThreadId }) =>
          childThreadId === undefined
            ? { kind: "subagent" as const }
            : { kind: "subagent" as const, childThreadId },
        ),
        encode: SchemaGetter.transform(({ childThreadId }) => ({
          kind: "background_task" as const,
          work: "subagent" as const,
          ...(childThreadId === undefined ? {} : { childThreadId }),
        })),
      }),
    ),
    Schema.Struct({ kind: Schema.Literal("background_command").transform("command") }),
    SubagentNotificationSource,
    CommandNotificationSource,
    Schema.Struct({
      kind: Schema.Literal("monitor"),
      pullRequest: Schema.optional(MonitorPullRequestStamp),
      /** The other pull requests one wake covers; outdated ones leave it before it starts. */
      otherPullRequests: Schema.optional(Schema.Array(MonitorPullRequestStamp)),
    }),
    Schema.Struct({ kind: Schema.Literal("background_task") }),
    Schema.Struct({ kind: Schema.Literal("system") }),
  ],
  (kind) => Schema.Struct({ kind }),
  () => ({ kind: "background_task" }),
);
export type ExecutionNotificationSource = typeof ExecutionNotificationSource.Type;

export const ExecutionNotification = Schema.Struct({
  source: ExecutionNotificationSource,
  outcome: ExecutionNotificationOutcome,
  summary: TrimmedNonEmptyString,
  detail: Schema.optional(Schema.String),
});
export type ExecutionNotification = typeof ExecutionNotification.Type;

/** Why T3 Code compacted a thread on its own, on the `/compact` it sent. */
export const ExecutionIdleCompaction = Schema.Literals(["beforeCacheExpires", "onReturn"]);
export type ExecutionIdleCompaction = typeof ExecutionIdleCompaction.Type;
