import type {
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2CheckpointScope,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ContextTransfer,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2ModelSwitch,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type * as DateTime from "effect/DateTime";

export function steeringRestartEvents({
  threadId,
  thread,
  targetRun: { executionLocation: _previousLocation, ...targetRun },
  rootNodeId,
  currentAttempt,
  currentRootNode,
  modelSelection,
  messageId,
  now,
  selectionChanged,
  providerInstanceChanged,
  providerThreadChanged,
  restartProviderThread,
  restartHandoff,
  restartTransfer,
  nextAttemptId,
  attemptOrdinal,
  nextRootNodeId,
  checkpointScope,
}: {
  readonly threadId: ThreadId;
  readonly thread: OrchestrationV2AppThread;
  readonly targetRun: OrchestrationV2Run;
  readonly rootNodeId: NodeId;
  readonly currentAttempt: OrchestrationV2RunAttempt | undefined;
  readonly currentRootNode: OrchestrationV2ExecutionNode | undefined;
  readonly modelSelection: ModelSelection;
  readonly messageId: MessageId;
  readonly now: DateTime.Utc;
  readonly selectionChanged: boolean;
  readonly providerInstanceChanged: boolean;
  readonly providerThreadChanged: boolean;
  readonly restartProviderThread: OrchestrationV2ProviderThread;
  readonly restartHandoff: OrchestrationV2ContextHandoff | null;
  readonly restartTransfer: OrchestrationV2ContextTransfer | null;
  readonly nextAttemptId: OrchestrationV2RunAttempt["id"];
  readonly attemptOrdinal: number;
  readonly nextRootNodeId: NodeId;
  readonly checkpointScope: OrchestrationV2CheckpointScope;
}): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [];
  const restartedRun: OrchestrationV2Run = {
    ...targetRun,
    providerInstanceId: modelSelection.instanceId,
    modelSelection,
    providerThreadId: restartProviderThread.id,
    rootNodeId: nextRootNodeId,
    activeAttemptId: nextAttemptId,
    userMessageId: messageId,
    status: "starting",
    contextHandoffId: restartHandoff?.id ?? targetRun.contextHandoffId,
  };
  const nextAttempt: OrchestrationV2RunAttempt = {
    id: nextAttemptId,
    runId: targetRun.id,
    attemptOrdinal,
    rootNodeId: nextRootNodeId,
    providerInstanceId: modelSelection.instanceId,
    providerThreadId: restartProviderThread.id,
    providerTurnId: null,
    reason: "steering_restart",
    status: "pending",
    startedAt: null,
    completedAt: null,
  };
  const nextRootNode: OrchestrationV2ExecutionNode = {
    id: nextRootNodeId,
    threadId,
    runId: targetRun.id,
    parentNodeId: null,
    rootNodeId: nextRootNodeId,
    kind: "root_turn",
    status: "pending",
    countsForRun: true,
    providerThreadId: restartProviderThread.id,
    providerTurnId: null,
    nativeItemRef: null,
    runtimeRequestId: null,
    checkpointScopeId: checkpointScope.id,
    startedAt: null,
    completedAt: null,
  };
  if (currentAttempt !== undefined) {
    events.push({
      type: "run-attempt.updated",
      threadId,
      runId: targetRun.id,
      nodeId: rootNodeId,
      providerInstanceId: targetRun.providerInstanceId,
      occurredAt: now,
      payload: { ...currentAttempt, status: "superseded", completedAt: now },
    });
  }
  if (currentRootNode !== undefined) {
    events.push({
      type: "node.updated",
      threadId,
      runId: targetRun.id,
      nodeId: rootNodeId,
      providerInstanceId: targetRun.providerInstanceId,
      occurredAt: now,
      payload: { ...currentRootNode, status: "interrupted", completedAt: now },
    });
  }
  if (selectionChanged) {
    events.push({
      type: providerInstanceChanged ? "thread.provider-switched" : "thread.model-selection-updated",
      threadId,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: {
        ...thread,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        updatedAt: now,
      },
    });
  }
  if (providerThreadChanged) {
    events.push({
      type: "provider-thread.updated",
      threadId,
      driver: restartProviderThread.driver,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: restartProviderThread,
    });
  }
  if (restartHandoff !== null) {
    events.push({
      type: "context-handoff.updated",
      threadId,
      runId: targetRun.id,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: restartHandoff,
    });
  }
  if (restartTransfer !== null) {
    events.push({
      type: "context-transfer.created",
      threadId,
      runId: targetRun.id,
      providerInstanceId: modelSelection.instanceId,
      occurredAt: now,
      payload: restartTransfer,
    });
  }
  events.push({
    type: "run.updated",
    threadId,
    runId: targetRun.id,
    nodeId: nextRootNodeId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
    payload: restartedRun,
  });
  events.push({
    type: "run-attempt.created",
    threadId,
    runId: targetRun.id,
    nodeId: nextRootNodeId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
    payload: nextAttempt,
  });
  events.push({
    type: "node.updated",
    threadId,
    runId: targetRun.id,
    nodeId: nextRootNodeId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
    payload: nextRootNode,
  });
  events.push({
    type: "checkpoint-scope.created",
    threadId,
    runId: targetRun.id,
    nodeId: nextRootNodeId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
    payload: checkpointScope,
  });
  return events;
}

export function steeringRestartHandoffEvent({
  threadId,
  runId,
  nextRootNodeId,
  providerThreadId,
  modelSelection,
  restartHandoff,
  runs,
  steeringOrdinal,
  now,
  turnItemId,
}: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly nextRootNodeId: NodeId;
  readonly providerThreadId: OrchestrationV2ProviderThread["id"];
  readonly modelSelection: ModelSelection;
  readonly restartHandoff: OrchestrationV2ContextHandoff;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly steeringOrdinal: number;
  readonly now: DateTime.Utc;
  readonly turnItemId: TurnItemId;
}): Omit<Extract<OrchestrationV2DomainEvent, { type: "turn-item.updated" }>, "id"> {
  const covered = restartHandoff.coveredRunOrdinals;
  const coveredRuns = runs.filter(
    (run) => run.ordinal >= covered.from && run.ordinal <= covered.to,
  );
  return {
    type: "turn-item.updated",
    threadId,
    runId,
    nodeId: nextRootNodeId,
    providerInstanceId: modelSelection.instanceId,
    occurredAt: now,
    payload: {
      id: turnItemId,
      threadId,
      runId,
      nodeId: nextRootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: steeringOrdinal,
      status: "completed",
      title: "Provider handoff",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "handoff",
      contextHandoffId: restartHandoff.id,
      fromProviderThreadIds: restartHandoff.fromProviderThreadIds,
      toProviderThreadId: restartHandoff.toProviderThreadId,
      fromProviderInstanceIds: Array.from(
        new Set(coveredRuns.map((run) => run.providerInstanceId)),
      ),
      toProviderInstanceId: modelSelection.instanceId,
      fromModelSelections: Array.from(
        new Map(
          coveredRuns.map((run) => [
            `${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
            run.modelSelection,
          ]),
        ).values(),
      ),
      toModel: modelSelection.model,
      strategy: restartHandoff.strategy,
      summary: restartHandoff.summaryText,
    },
  };
}

export type SteeringMessageContent = Pick<
  OrchestrationV2ConversationMessage,
  | "text"
  | "attachments"
  | "context"
  | "createdBy"
  | "creationSource"
  | "scheduledTaskId"
  | "senderThreadId"
  | "linkedSender"
  | "idleCompaction"
  | "delegatedCompletion"
  | "notification"
> & { readonly messageId: MessageId };

export function steeringMessageRecords(
  input: SteeringMessageContent & {
    readonly command: {
      readonly type: "message.dispatch" | "queued-message.promote-to-steer";
      readonly threadId: ThreadId;
    };
  },
  messageInput: {
    readonly runId: RunId;
    readonly nodeId: NodeId;
    readonly providerThreadId: OrchestrationV2ProviderThread["id"];
    readonly providerTurnId: OrchestrationV2ProviderTurn["id"] | null;
    readonly ordinal: number;
    readonly now: DateTime.Utc;
    readonly turnItemId: TurnItemId;
    readonly modelSwitch?: OrchestrationV2ModelSwitch | undefined;
  },
) {
  const { now, ordinal, turnItemId } = messageInput;
  const message: OrchestrationV2ConversationMessage = {
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    ...(input.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: input.delegatedCompletion }),
    ...(input.notification === undefined ? {} : { notification: input.notification }),
    ...(input.scheduledTaskId === undefined ? {} : { scheduledTaskId: input.scheduledTaskId }),
    ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
    ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
    ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
    id: input.messageId,
    threadId: input.command.threadId,
    runId: messageInput.runId,
    nodeId: messageInput.nodeId,
    role: "user",
    text: input.text,
    attachments: input.attachments,
    ...(input.context ? { context: input.context } : {}),
    streaming: false,
    createdAt: now,
    updatedAt: now,
  };
  const turnItem: OrchestrationV2TurnItem = {
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    ...(input.scheduledTaskId === undefined ? {} : { scheduledTaskId: input.scheduledTaskId }),
    ...(input.senderThreadId === undefined ? {} : { senderThreadId: input.senderThreadId }),
    ...(input.linkedSender === undefined ? {} : { linkedSender: input.linkedSender }),
    ...(input.idleCompaction === undefined ? {} : { idleCompaction: input.idleCompaction }),
    id: turnItemId,
    threadId: input.command.threadId,
    runId: messageInput.runId,
    nodeId: messageInput.nodeId,
    providerThreadId: messageInput.providerThreadId,
    providerTurnId: messageInput.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: messageInput.providerTurnId === null ? "completed" : "pending",
    title: null,
    startedAt: now,
    completedAt: messageInput.providerTurnId === null ? now : null,
    updatedAt: now,
    type: "user_message",
    messageId: input.messageId,
    inputIntent:
      input.command.type === "queued-message.promote-to-steer"
        ? "promoted_queued_to_steer"
        : "steer",
    text: input.text,
    attachments: input.attachments,
    ...(input.context ? { context: input.context } : {}),
    ...(messageInput.modelSwitch === undefined ? {} : { modelSwitch: messageInput.modelSwitch }),
  };
  return { message, turnItem };
}
