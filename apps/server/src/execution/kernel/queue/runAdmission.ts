import type {
  ModelSelection,
  ExecutionCheckpointScope,
  ExecutionCommand,
  ExecutionConversationMessage,
  ExecutionDomainEvent,
  ExecutionNode,
  ExecutionProviderThread,
  ExecutionRun,
  ExecutionRunAttempt,
  ExecutionThreadProjection,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";
import { nextRunOrdinal } from "./queueOrder.ts";

export function reserveRunIdentity(
  allocator: IdAllocatorV2["Service"],
  projection: Pick<ExecutionThreadProjection, "thread" | "runs">,
) {
  const ordinal = nextRunOrdinal(projection);
  const runId = allocator.derive.run({ threadId: projection.thread.id, ordinal });
  return {
    runId,
    ordinal,
    rootNodeId: allocator.derive.rootNode({ runId }),
    attemptId: allocator.derive.runAttempt({ runId, attemptOrdinal: 1 }),
  };
}

type RunMode =
  | {
      readonly status: "queued";
      readonly held: boolean;
      readonly steerWhenReadyRunId: ExecutionRun["steerWhenReadyRunId"];
    }
  | { readonly status: "starting"; readonly wake: Pick<ExecutionRun, "workStartedAt"> }
  | {
      readonly status: "preparing";
      readonly wake: Pick<ExecutionRun, "workStartedAt">;
      readonly workspaceStrategy: ExecutionRun["workspacePreparation"];
    };

interface RunAdmission {
  readonly identity: ReturnType<typeof reserveRunIdentity>;
  readonly command: Extract<ExecutionCommand, { readonly type: "message.dispatch" }>;
  readonly admitted: {
    readonly freshContext: boolean;
    readonly output: Pick<ExecutionRun, "outputSchema">;
    readonly dispatchText: string;
    readonly delegatedCompletion: ExecutionConversationMessage["delegatedCompletion"];
    readonly notification: ExecutionConversationMessage["notification"];
  };
  readonly mode: RunMode;
  readonly modelSelection: ModelSelection;
  readonly providerThreadId: ExecutionProviderThread["id"];
  readonly checkpointScope: ExecutionCheckpointScope | null;
  readonly contextHandoffId: ExecutionRun["contextHandoffId"];
  readonly continuedTaskId: ExecutionRun["delegatedTaskId"];
  readonly followsThreadSelection: boolean;
  readonly now: DateTime.Utc;
  readonly supersededFork?: Omit<ExecutionDomainEvent, "id">;
  readonly handoffItem?: ExecutionTurnItem | null;
}

function initialRun(input: RunAdmission): ExecutionRun {
  const { command, mode, modelSelection, providerThreadId, continuedTaskId, now } = input;
  const { runId, ordinal, attemptId, rootNodeId } = input.identity;
  const { freshContext, output } = input.admitted;
  return {
    id: runId,
    threadId: command.threadId,
    ordinal,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId,
    userMessageId: command.messageId,
    rootNodeId,
    activeAttemptId: attemptId,
    status: mode.status,
    queuePosition: mode.status === "queued" ? ordinal : null,
    ...(mode.status === "queued"
      ? {
          queueRevision: 0,
          ...(mode.held ? { queueHeld: true } : {}),
          ...(mode.steerWhenReadyRunId === undefined
            ? {}
            : { steerWhenReadyRunId: mode.steerWhenReadyRunId }),
        }
      : mode.wake),
    requestedAt: now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: input.contextHandoffId,
    ...(command.restartContinuationOfRunId === undefined
      ? {}
      : { restartContinuationOfRunId: command.restartContinuationOfRunId }),
    ...(command.manualContinuationOfRunId === undefined
      ? {}
      : { manualContinuationOfRunId: command.manualContinuationOfRunId }),
    ...(command.usageLimitContinuationOfRunId === undefined
      ? {}
      : { usageLimitContinuationOfRunId: command.usageLimitContinuationOfRunId }),
    ...(mode.status === "preparing" && mode.workspaceStrategy !== undefined
      ? { workspacePreparation: mode.workspaceStrategy }
      : {}),
    ...(continuedTaskId === undefined ? {} : { delegatedTaskId: continuedTaskId }),
    ...(freshContext ? { freshContext: true } : {}),
    ...output,
  };
}

export function initialRunEvents(input: RunAdmission) {
  const run = initialRun(input);
  const { command, modelSelection, providerThreadId, checkpointScope, now } = input;
  const { runId, attemptId, rootNodeId } = input.identity;
  const { dispatchText, delegatedCompletion, notification } = input.admitted;
  const attempt: ExecutionRunAttempt = {
    id: attemptId,
    runId,
    attemptOrdinal: 1,
    rootNodeId,
    providerInstanceId: modelSelection.instanceId,
    providerThreadId,
    providerTurnId: null,
    reason: "initial",
    status: "pending",
    startedAt: null,
    completedAt: null,
  };
  const rootNode: ExecutionNode = {
    id: rootNodeId,
    threadId: command.threadId,
    runId,
    parentNodeId: null,
    rootNodeId,
    kind: "root_turn",
    status: "pending",
    countsForRun: true,
    providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: checkpointScope?.id ?? null,
    startedAt: null,
    completedAt: null,
  };
  const message: ExecutionConversationMessage = {
    createdBy: command.createdBy,
    creationSource: command.creationSource,
    ...(command.scheduledTaskId === undefined ? {} : { scheduledTaskId: command.scheduledTaskId }),
    ...(command.senderThreadId === undefined ? {} : { senderThreadId: command.senderThreadId }),
    ...(command.linkedSender === undefined ? {} : { linkedSender: command.linkedSender }),
    ...(command.idleCompaction === undefined ? {} : { idleCompaction: command.idleCompaction }),
    ...(input.followsThreadSelection ? { followsThreadSelection: true as const } : {}),
    id: command.messageId,
    threadId: command.threadId,
    runId,
    nodeId: rootNodeId,
    role: "user",
    text: dispatchText,
    ...(command.context ? { context: command.context } : {}),
    attachments: command.attachments,
    streaming: false,
    createdAt: now,
    updatedAt: now,
    ...(delegatedCompletion === undefined ? {} : { delegatedCompletion }),
    ...(notification === undefined ? {} : { notification }),
  };

  // Replay must see the run before the superseded transfer and the handoff before its prompt.
  const scope = {
    threadId: command.threadId,
    runId,
    nodeId: rootNodeId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
  };
  const events: Array<Omit<ExecutionDomainEvent, "id">> = [
    { ...scope, type: "run.created", payload: run },
  ];
  if (input.supersededFork) events.push(input.supersededFork);
  events.push(
    { ...scope, type: "run-attempt.created", payload: attempt },
    { ...scope, type: "node.updated", payload: rootNode },
  );
  if (checkpointScope)
    events.push({ ...scope, type: "checkpoint-scope.created", payload: checkpointScope });
  if (input.handoffItem)
    events.push({ ...scope, type: "turn-item.updated", payload: input.handoffItem });
  events.push({ ...scope, type: "message.updated", payload: message });
  return { scope, events, message, run };
}
