import { SourceOwner, SourceRevisionRef } from "@exodus/contracts/source";
import { ToolId } from "@exodus/contracts/execution";
import {
  HostGrantRequest,
  RemoteRunLocator,
  WorkAttempt,
  type WorkAttemptProjection,
  WorkDeliveryProjection,
  WorkItem,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface WorkItemRow {
  readonly hostGrantJson: string | null;
  readonly workItemId: string;
  readonly title: string | null;
  readonly goal: string;
  readonly completionCondition: string;
  readonly originConversationId: string | null;
  readonly originBindingId: string | null;
  readonly originMessageId: string | null;
  readonly originInitiatorKind: string;
  readonly originInitiatorBotId: string | null;
  readonly originDeliveryId: string | null;
  readonly workflowRunId: string | null;
  readonly workflowStepName: string | null;
  readonly originAudienceJson: string;
  readonly responsibleBotId: string;
  readonly projectId: string | null;
  readonly targetEnvironmentId: string;
  readonly remoteProjectId: string | null;
  readonly workspaceStrategy: string;
  readonly status: string;
  readonly waitingReason: string | null;
  readonly rejectionReason: string | null;
  readonly causalRootId: string | null;
  readonly causalDepth: number;
  readonly currentAttemptId: string | null;
  readonly resultSourceId: string | null;
  readonly resultSourceRevision: number | null;
  readonly artifactsJson: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkAttemptRow {
  readonly attemptId: string;
  readonly workItemId: string;
  readonly attemptOrdinal: number;
  readonly bindingId: string;
  readonly childThreadId: string;
  readonly launchMode: string;
  readonly parentRunId: string | null;
  readonly delegatedTaskId: string | null;
  readonly runId: string | null;
  readonly executionSnapshotId: string | null;
  readonly phase: string;
  readonly terminalOutcome: string | null;
  readonly resultSourceId: string | null;
  readonly resultSourceRevision: number | null;
  readonly failureReason: string | null;
  readonly isArchivedLateResult: number;
  readonly targetEnvironmentId: string;
  readonly remoteProjectId: string | null;
  readonly workspaceStrategy: string;
  readonly dispatchReceiptKey: string | null;
  readonly remoteRunJson: string | null;
  readonly remoteAllowedToolIdsJson: string | null;
  readonly completionWake: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkDeliveryRow {
  readonly deliveryId: string;
  readonly workItemId: string;
  readonly attemptId: string;
  readonly targetConversationId: string | null;
  readonly targetBindingId: string | null;
  readonly kind: string;
  readonly resultSourceId: string | null;
  readonly resultSourceRevision: number | null;
  readonly publishedAt: string;
  readonly uiDeliveredAt: string | null;
  readonly userViewedAt: string | null;
  readonly observedByRunId: string | null;
  readonly observedAt: string | null;
  readonly version: number;
}

const SourceOwnerJson = Schema.fromJsonString(SourceOwner);

const SourceArtifactsJson = Schema.fromJsonString(Schema.Array(SourceRevisionRef));

const decodeAudienceJson = Schema.decodeUnknownEffect(SourceOwnerJson);

export const encodeAudienceJson = Schema.encodeEffect(SourceOwnerJson);

const decodeArtifactsJson = Schema.decodeUnknownEffect(SourceArtifactsJson);

export const encodeArtifactsJson = Schema.encodeEffect(SourceArtifactsJson);

const decodeWorkItem = Schema.decodeUnknownEffect(WorkItem);
const decodeHostGrant = Schema.decodeEffect(Schema.fromJsonString(HostGrantRequest));

const decodeWorkAttempt = Schema.decodeUnknownEffect(WorkAttempt);
const RemoteRunJson = Schema.fromJsonString(RemoteRunLocator);
const decodeRemoteRunJson = Schema.decodeUnknownEffect(RemoteRunJson);
export const encodeRemoteRunJson = Schema.encodeEffect(RemoteRunJson);
const RemoteAllowedToolIdsJson = Schema.fromJsonString(Schema.Array(ToolId));
const decodeRemoteAllowedToolIdsJson = Schema.decodeUnknownEffect(RemoteAllowedToolIdsJson);

const decodeWorkDelivery = Schema.decodeUnknownEffect(WorkDeliveryProjection);

const toResultRef = (sourceId: string | null, revision: number | null) =>
  sourceId === null ? null : { sourceId, revision };

export const toWorkItem = Effect.fn("ExodusWorkStore.toWorkItem")(function* (row: WorkItemRow) {
  const audience = yield* decodeAudienceJson(row.originAudienceJson);
  const artifacts = yield* decodeArtifactsJson(row.artifactsJson);
  const { originInitiatorKind: kind } = row;
  const initiator =
    kind === "bot"
      ? { kind, botId: row.originInitiatorBotId }
      : kind === "automation"
        ? { kind, deliveryId: row.originDeliveryId }
        : { kind: "workflow_step", runId: row.workflowRunId, stepName: row.workflowStepName };
  return yield* decodeWorkItem({
    workItemId: row.workItemId,
    ...(row.hostGrantJson === null
      ? {}
      : { hostGrantRequest: yield* decodeHostGrant(row.hostGrantJson) }),
    title: row.title,
    goal: row.goal,
    completionCondition: row.completionCondition,
    origin: {
      conversationId: row.originConversationId,
      bindingId: row.originBindingId,
      messageId: row.originMessageId,
      initiator,
      audience,
    },
    responsibleBotId: row.responsibleBotId,
    projectId: row.projectId,
    ...(row.targetEnvironmentId === "local"
      ? {}
      : { targetEnvironmentId: row.targetEnvironmentId }),
    ...(row.remoteProjectId === null ? {} : { remoteProjectId: row.remoteProjectId }),
    ...(row.workspaceStrategy === "project_root"
      ? {}
      : { workspaceStrategy: row.workspaceStrategy }),
    currentAttemptId: row.currentAttemptId,
    result: toResultRef(row.resultSourceId, row.resultSourceRevision),
    artifacts,
    ...(row.causalRootId === null ? {} : { causalRootId: row.causalRootId }),
    ...(row.causalRootId !== null || row.causalDepth > 0 ? { causalDepth: row.causalDepth } : {}),
    status: row.status,
    ...(row.status === "waiting" ? { waitingReason: row.waitingReason } : {}),
    ...(row.status === "rejected" && row.rejectionReason !== null
      ? { rejectionReason: row.rejectionReason }
      : {}),
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}, Effect.orDie);

export const toWorkAttempt = Effect.fn("ExodusWorkStore.toWorkAttempt")(function* (
  row: WorkAttemptRow,
) {
  const remoteRun =
    row.remoteRunJson === null ? null : yield* decodeRemoteRunJson(row.remoteRunJson);
  const remoteAllowedToolIds =
    row.remoteAllowedToolIdsJson === null
      ? null
      : yield* decodeRemoteAllowedToolIdsJson(row.remoteAllowedToolIdsJson);
  const {
    targetEnvironmentId,
    remoteProjectId,
    workspaceStrategy,
    dispatchReceiptKey,
    remoteRunJson: _remoteRunJson,
    remoteAllowedToolIdsJson: _remoteAllowedToolIdsJson,
    completionWake,
    resultSourceId: _resultSourceId,
    resultSourceRevision: _resultSourceRevision,
    isArchivedLateResult,
    ...rest
  } = row;
  return yield* decodeWorkAttempt({
    ...rest,
    result: toResultRef(row.resultSourceId, row.resultSourceRevision),
    isArchivedLateResult: isArchivedLateResult === 1,
    ...(targetEnvironmentId === "local" ? {} : { targetEnvironmentId }),
    ...(remoteProjectId === null ? {} : { remoteProjectId }),
    ...(workspaceStrategy === "project_root" ? {} : { workspaceStrategy }),
    ...(dispatchReceiptKey === null ? {} : { dispatchReceiptKey }),
    ...(remoteRun === null ? {} : { remoteRun }),
    ...(remoteAllowedToolIds === null ? {} : { remoteAllowedToolIds }),
    ...(completionWake === "origin" ? {} : { completionWake }),
  });
}, Effect.orDie);

export function projectWorkAttempt({ remoteRun, ...attempt }: WorkAttempt): WorkAttemptProjection {
  // A late or unrelated peer receipt cannot supply a location or interaction for this attempt.
  const verifiedRemote =
    remoteRun !== undefined &&
    remoteRun !== null &&
    remoteRun.environmentId === attempt.targetEnvironmentId &&
    remoteRun.remoteProjectId === (attempt.remoteProjectId ?? null) &&
    remoteRun.runId !== null &&
    remoteRun.runId === attempt.runId &&
    remoteRun.threadId !== null &&
    remoteRun.bindingId !== null;
  if (!verifiedRemote) return attempt;
  const pendingInteractions =
    attempt.phase !== "result_committed" &&
    remoteRun.pendingInteractions !== undefined &&
    remoteRun.pendingInteractions.length > 0
      ? remoteRun.pendingInteractions
      : undefined;
  return {
    ...attempt,
    ...(remoteRun.workspacePath ? { remoteWorkspacePath: remoteRun.workspacePath } : {}),
    ...(attempt.phase === "result_committed" &&
    !attempt.isArchivedLateResult &&
    (attempt.terminalOutcome === "completed" || attempt.terminalOutcome === "failed")
      ? { remoteDiff: remoteRun.diffArtifact?.state ?? "unavailable" }
      : {}),
    ...(pendingInteractions ? { remotePendingInteractions: pendingInteractions } : {}),
  };
}

export const toWorkDelivery = (row: WorkDeliveryRow) =>
  decodeWorkDelivery({
    ...row,
    result: toResultRef(row.resultSourceId, row.resultSourceRevision),
  }).pipe(Effect.orDie);
