import type {
  ModelSelection,
  OrchestrationV2CheckpointScope,
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";
import { nextRunOrdinal } from "./queueOrder.ts";

export function reserveRunIdentity(
  allocator: IdAllocatorV2["Service"],
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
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
      readonly steerWhenReadyRunId: OrchestrationV2Run["steerWhenReadyRunId"];
    }
  | { readonly status: "starting"; readonly wake: Pick<OrchestrationV2Run, "workStartedAt"> }
  | {
      readonly status: "preparing";
      readonly wake: Pick<OrchestrationV2Run, "workStartedAt">;
      readonly workspaceStrategy: OrchestrationV2Run["workspacePreparation"];
    };

interface RunAdmission {
  readonly identity: ReturnType<typeof reserveRunIdentity>;
  readonly command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
  readonly admitted: {
    readonly freshContext: boolean;
    readonly output: Pick<OrchestrationV2Run, "outputSchema">;
    readonly dispatchText: string;
    readonly delegatedCompletion: OrchestrationV2ConversationMessage["delegatedCompletion"];
    readonly notification: OrchestrationV2ConversationMessage["notification"];
  };
  readonly mode: RunMode;
  readonly modelSelection: ModelSelection;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly checkpointScope: OrchestrationV2CheckpointScope | null;
  readonly contextHandoffId: OrchestrationV2Run["contextHandoffId"];
  readonly continuedTaskId: OrchestrationV2Run["delegatedTaskId"];
  readonly followsThreadSelection: boolean;
  readonly now: DateTime.Utc;
  readonly supersededFork?: Omit<OrchestrationV2DomainEvent, "id">;
  readonly handoffItem?: OrchestrationV2TurnItem | null;
}

function initialRun(input: RunAdmission): OrchestrationV2Run {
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
  const attempt: OrchestrationV2RunAttempt = {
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
  const rootNode: OrchestrationV2ExecutionNode = {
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
  const message: OrchestrationV2ConversationMessage = {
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
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [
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
