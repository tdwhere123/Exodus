import { CommandId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2Run,
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";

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
  const legacyQueuedTurnItem = projection.turnItems.find(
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
    legacyQueuedTurnItem,
    storedProviderThread,
    storedCheckpointScope,
    queuedMessage,
  };
}
