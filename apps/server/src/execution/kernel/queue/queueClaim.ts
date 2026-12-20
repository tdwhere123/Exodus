import { CommandId } from "@exodus/contracts/protocol/identity";
import type {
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
