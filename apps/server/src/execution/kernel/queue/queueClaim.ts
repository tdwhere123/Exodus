import { CommandId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2Run,
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type * as DateTime from "effect/DateTime";

import { nextRunOrdinal } from "./queueOrder.ts";

export function readQueuedRunClaim(
  projection: OrchestrationV2ThreadProjection,
  queuedRun: OrchestrationV2Run,
  queuedMessage: OrchestrationV2ConversationMessage | undefined,
) {
  // Move queued ordinals after runs that started while they waited to preserve transcript and checkpoint order.
  // Started runs have prompts; cancelled queued messages do not.
  const startedAhead = projection.runs.some(
    (run) =>
      run.ordinal > queuedRun.ordinal &&
      run.status !== "queued" &&
      (run.startedAt !== null || (run.status !== "cancelled" && run.status !== "rolled_back")),
  );
  const ordinal = startedAhead ? nextRunOrdinal(projection) : queuedRun.ordinal;
  const commandId = CommandId.make(`command:system:start-queued:${queuedRun.id}`);
  const rootNodeId = queuedRun.rootNodeId;
  const attemptId = queuedRun.activeAttemptId;
  const providerThreadId = queuedRun.providerThreadId;
  if (rootNodeId === null || attemptId === null || providerThreadId === null) return;

  const rootNode = projection.nodes.find((candidate) => candidate.id === rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === attemptId);
  // Unread steering and restart recovery retain a real item, including its transcript ordinal.
  const queuedTurnItem = projection.turnItems.find(
    (candidate): candidate is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
      candidate.type === "user_message" &&
      candidate.runId === queuedRun.id &&
      candidate.messageId === queuedRun.userMessageId,
  );
  const storedProviderThread = projection.providerThreads.find(
    (candidate) => candidate.id === providerThreadId,
  );
  const storedCheckpointScope = projection.checkpointScopes.find(
    (scope) => scope.id === rootNode?.checkpointScopeId,
  );
  if (
    rootNode === undefined ||
    attempt === undefined ||
    queuedMessage === undefined ||
    storedProviderThread === undefined ||
    (rootNode.checkpointScopeId !== null && storedCheckpointScope === undefined)
  ) {
    return;
  }

  return {
    commandId,
    ordinal,
    rootNode,
    attempt,
    queuedTurnItem,
    storedProviderThread,
    storedCheckpointScope,
    queuedMessage,
  };
}

type UserTurnItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }>;

// Direct and queued starts materialize the same admitted message; the caller owns execution scope.
export function userTurnItemForRun(
  message: OrchestrationV2ConversationMessage,
  scope: Pick<
    UserTurnItem,
    "id" | "runId" | "nodeId" | "providerThreadId" | "ordinal" | "inputIntent"
  >,
  now: DateTime.Utc,
): UserTurnItem {
  return {
    ...scope,
    threadId: message.threadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "user_message",
    messageId: message.id,
    text: message.text,
    ...(message.context ? { context: message.context } : {}),
    attachments: message.attachments,
    createdBy: message.createdBy,
    creationSource: message.creationSource,
    ...(message.scheduledTaskId === undefined ? {} : { scheduledTaskId: message.scheduledTaskId }),
    ...(message.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
    ...(message.linkedSender === undefined ? {} : { linkedSender: message.linkedSender }),
    ...(message.idleCompaction === undefined ? {} : { idleCompaction: message.idleCompaction }),
  };
}

function reservedMergeBack(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers">,
  run: OrchestrationV2Run,
) {
  return projection.contextTransfers.find(
    (candidate) =>
      candidate.type === "merge_back" &&
      candidate.status === "pending" &&
      candidate.targetRunId === run.id,
  );
}

function runScope(
  run: Pick<OrchestrationV2Run, "id" | "threadId" | "providerInstanceId">,
  now: DateTime.Utc,
) {
  return {
    threadId: run.threadId,
    runId: run.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
  };
}

/** Consume the reserved merge-back when the queued run actually starts. */
export function mergeBackClaimEvents(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers">,
  queuedRun: OrchestrationV2Run,
  now: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const contextHandoffId = queuedRun.contextHandoffId;
  const transfer = reservedMergeBack(projection, queuedRun);
  if (transfer === undefined || contextHandoffId === null) return [];
  return [
    {
      type: "context-transfer.updated",
      ...runScope(queuedRun, now),
      payload: {
        ...transfer,
        status: "consumed",
        resolution: { strategy: "fork_delta_context", contextHandoffId },
        error: null,
        updatedAt: now,
        consumedAt: now,
      },
    },
  ];
}

/** Unbind a reserved merge-back so cancel-before-claim can retry it. */
export function mergeBackReleaseEvents(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "contextHandoffs">,
  run: OrchestrationV2Run,
  now: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const scope = runScope(run, now);
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [];
  const transfer = reservedMergeBack(projection, run);
  if (transfer !== undefined) {
    events.push({
      type: "context-transfer.updated",
      ...scope,
      payload: {
        ...transfer,
        targetRunId: null,
        status: "pending",
        resolution: null,
        error: null,
        updatedAt: now,
        consumedAt: null,
      },
    });
  }
  const handoff = projection.contextHandoffs.find(
    (candidate) => candidate.id === run.contextHandoffId,
  );
  if (handoff !== undefined && handoff.status === "ready") {
    events.push({
      type: "context-handoff.updated",
      ...scope,
      payload: { ...handoff, status: "superseded", updatedAt: now },
    });
  }
  return events;
}

export function runEventScope(run: OrchestrationV2Run, now: DateTime.Utc, threadId = run.threadId) {
  return {
    ...runScope(run, now),
    threadId,
    ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
  };
}

export function queuedRunCancellationEvents(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "nodes" | "attempts" | "contextTransfers" | "contextHandoffs"
  >,
  run: OrchestrationV2Run,
  now: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
  const attempt = projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
  const scope = runEventScope(run, now);
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [
    {
      type: "run.updated",
      ...scope,
      payload: {
        ...run,
        status: "cancelled",
        queuePosition: null,
        completedAt: now,
        queueRevision: (run.queueRevision ?? 0) + 1,
      },
    },
  ];
  if (attempt !== undefined && rootNode !== undefined) {
    events.push({
      type: "run-attempt.updated",
      ...scope,
      nodeId: rootNode.id,
      payload: { ...attempt, status: "cancelled", completedAt: now },
    });
  }
  if (rootNode !== undefined) {
    events.push({
      type: "node.updated",
      ...scope,
      nodeId: rootNode.id,
      payload: { ...rootNode, status: "cancelled", completedAt: now },
    });
  }
  events.push(...mergeBackReleaseEvents(projection, run, now));
  return events;
}
