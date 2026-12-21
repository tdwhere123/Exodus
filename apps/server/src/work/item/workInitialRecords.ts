import {
  EntityVersion,
  type BindingId,
  type BotId,
  type IsoDateTime,
  type NodeId,
  type PositiveInt,
  type ProjectId,
  type RoomId,
  type RunId,
  type ThreadId,
  type WorkAttemptId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { ExecutionSnapshotId, ToolId } from "@exodus/contracts/execution";
import type {
  RemoteRunLocator,
  StartWorkerPayload,
  WorkAttempt,
  WorkCompletionWake,
  WorkLaunchMode,
  WorkOrigin,
  WorkTargetEnvironmentId,
  WorkWorkspaceStrategy,
} from "@exodus/contracts/work";

export const INITIAL_VERSION = EntityVersion.make(1);

export function resolveWorkerAudience(
  origin: { readonly botId: BotId; readonly roomId: RoomId | null } | null,
  payload: StartWorkerPayload,
): WorkOrigin["audience"] {
  return origin === null || payload.origin.conversationId === null
    ? payload.origin.audience
    : origin.roomId === null
      ? { kind: "bot_private", botId: origin.botId }
      : { kind: "room", roomId: origin.roomId };
}

interface AttemptRecordInput {
  readonly attemptId: WorkAttemptId;
  readonly workItemId: WorkItemId;
  readonly attemptOrdinal: typeof PositiveInt.Type;
  readonly bindingId: BindingId;
  readonly childThreadId: ThreadId;
  readonly launchMode: WorkLaunchMode;
  readonly parentRunId: RunId | null;
  readonly delegatedTaskId: NodeId | null;
  readonly executionSnapshotId?: ExecutionSnapshotId | null;
  readonly targetEnvironmentId?: WorkTargetEnvironmentId;
  readonly remoteProjectId?: ProjectId | null;
  readonly workspaceStrategy?: WorkWorkspaceStrategy;
  readonly dispatchReceiptKey?: string | null;
  readonly remoteRun?: RemoteRunLocator | null;
  readonly completionWake?: WorkCompletionWake;
  readonly remoteAllowedToolIds?: ReadonlyArray<ToolId>;
  readonly now: IsoDateTime;
}

export interface InitialWorkItemFieldsInput {
  readonly workItemId: WorkItemId;
  readonly title?: string | null;
  readonly goal: string;
  readonly completionCondition: string;
  readonly origin: WorkOrigin;
  readonly responsibleBotId: BotId;
  readonly projectId: ProjectId | null;
  readonly causalRootId?: string | null;
  readonly causalDepth?: number;
  readonly targetEnvironmentId?: WorkTargetEnvironmentId;
  readonly remoteProjectId?: ProjectId | null;
  readonly workspaceStrategy?: WorkWorkspaceStrategy;
  readonly now: IsoDateTime;
}

export type InitialWorkAttemptInput = Omit<AttemptRecordInput, "workItemId" | "attemptOrdinal">;

export function buildAttemptRecord(input: AttemptRecordInput): WorkAttempt {
  return {
    attemptId: input.attemptId,
    workItemId: input.workItemId,
    attemptOrdinal: input.attemptOrdinal,
    bindingId: input.bindingId,
    childThreadId: input.childThreadId,
    launchMode: input.launchMode,
    parentRunId: input.parentRunId,
    delegatedTaskId: input.delegatedTaskId,
    runId: null,
    executionSnapshotId: input.executionSnapshotId ?? null,
    phase: "accepted",
    terminalOutcome: null,
    result: null,
    failureReason: null,
    isArchivedLateResult: false,
    ...(input.targetEnvironmentId === undefined
      ? {}
      : { targetEnvironmentId: input.targetEnvironmentId }),
    ...(input.remoteProjectId === undefined ? {} : { remoteProjectId: input.remoteProjectId }),
    ...(input.workspaceStrategy === undefined
      ? {}
      : { workspaceStrategy: input.workspaceStrategy }),
    ...(input.dispatchReceiptKey === undefined
      ? {}
      : { dispatchReceiptKey: input.dispatchReceiptKey }),
    ...(input.remoteRun === undefined ? {} : { remoteRun: input.remoteRun }),
    ...(input.completionWake === undefined ? {} : { completionWake: input.completionWake }),
    ...(input.remoteAllowedToolIds === undefined
      ? {}
      : { remoteAllowedToolIds: [...input.remoteAllowedToolIds] }),
    version: INITIAL_VERSION,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function buildInitialWorkItemBase(
  input: InitialWorkItemFieldsInput & { readonly currentAttemptId: WorkAttemptId | null },
) {
  const trimmedTitle = input.title?.trim();
  const title = trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : null;
  return {
    workItemId: input.workItemId,
    title,
    goal: input.goal.trim(),
    completionCondition: input.completionCondition.trim(),
    origin: input.origin,
    responsibleBotId: input.responsibleBotId,
    projectId: input.projectId,
    ...(input.causalRootId !== undefined ? { causalRootId: input.causalRootId } : {}),
    ...(input.causalDepth !== undefined ? { causalDepth: input.causalDepth } : {}),
    ...(input.targetEnvironmentId === undefined
      ? {}
      : { targetEnvironmentId: input.targetEnvironmentId }),
    ...(input.remoteProjectId === undefined ? {} : { remoteProjectId: input.remoteProjectId }),
    ...(input.workspaceStrategy === undefined
      ? {}
      : { workspaceStrategy: input.workspaceStrategy }),
    currentAttemptId: input.currentAttemptId,
    result: null,
    artifacts: [],
    version: INITIAL_VERSION,
    createdAt: input.now,
    updatedAt: input.now,
  };
}
