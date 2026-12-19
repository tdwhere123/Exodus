import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import {
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  type ProjectId,
  type RunAttemptId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";

export function mainControlState(
  threadId: ThreadId,
  projectId: ProjectId,
  worktreePath: string | null,
  runId: RunId,
  activeAttemptId: RunAttemptId,
  queuedRunId?: RunId,
): Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "attempts"> {
  const now = DateTime.makeUnsafe("2026-06-21T00:00:00.000Z");
  const providerInstanceId = ProviderInstanceId.make("pi-unit");
  const modelSelection = { instanceId: providerInstanceId, model: "local/model-a" };
  const rootNodeId = NodeId.make(`root:${runId}`);
  const providerThreadId = ProviderThreadId.make(`provider:${threadId}`);
  const run = {
    threadId,
    providerInstanceId,
    modelSelection,
    queueRevision: 0,
    requestedAt: now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  return {
    thread: {
      id: threadId,
      projectId,
      title: "Main",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath,
      activeProviderThreadId: providerThreadId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [
      {
        ...run,
        id: runId,
        ordinal: 1,
        providerThreadId,
        userMessageId: MessageId.make(`message:${runId}`),
        rootNodeId,
        activeAttemptId,
        status: "running",
        startedAt: now,
      },
      ...(queuedRunId === undefined
        ? []
        : [
            {
              ...run,
              id: queuedRunId,
              ordinal: 2,
              providerThreadId: null,
              userMessageId: MessageId.make(`message:${queuedRunId}`),
              rootNodeId: null,
              activeAttemptId: null,
              status: "queued" as const,
              startedAt: null,
            },
          ]),
    ],
    attempts: [
      {
        id: activeAttemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "initial",
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    ],
  };
}
