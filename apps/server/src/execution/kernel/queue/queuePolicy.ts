import type { CommandId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  ExecutionAppThread,
  ExecutionConversationMessage,
  ExecutionQueuePause,
  ExecutionRun,
  ExecutionServerCommand,
  ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  usageLimitBlockedRun,
} from "@exodus/shared/executionThreadError";
import * as DateTime from "effect/DateTime";

import { isActiveRun, queuedRunsInDeliveryOrder } from "./queueOrder.ts";

export const hasUserStopHold = (thread: Pick<ExecutionAppThread, "queuePause">) =>
  thread.queuePause?.hold != null;

// Once return has begun, only the pinned list can be resumed, even if the
// process-bound reply is no longer available or a duplicate reply disagrees.
export function steerClearOutcome(
  clear: NonNullable<ExecutionQueuePause["hold"]>["steerClear"],
  reply?:
    | Extract<ExecutionServerCommand, { type: "queue.reconcile-steer-clear" }>["outcome"]
    | void,
) {
  switch (clear.status) {
    case "pending":
      return reply ?? { status: "unknown" as const };
    case "returning":
      return { status: "cleared" as const, unreadMessageIds: clear.messageIds };
    case "unknown":
    case "reconciled":
      return;
  }
}

export function unresolvedWorktreeRun(
  projection: Pick<ExecutionThreadProjection, "thread" | "runs">,
) {
  if (projection.thread.worktreePath !== null) return;
  return projection.runs.findLast(
    (run) =>
      (run.status === "failed" || run.status === "interrupted") &&
      run.startedAt === null &&
      run.workspacePreparation?.type === "worktree",
  );
}

export function pendingUnreadSteer(item: ExecutionThreadProjection["turnItems"][number]) {
  return (
    item.type === "user_message" &&
    item.status === "pending" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
  );
}

// A declined delivery and a native clear both return the original message,
// including its frozen sender, model and completion ownership.
export function unreadSteerCommand(
  commandId: CommandId,
  threadId: ThreadId,
  run: ExecutionRun,
  message: ExecutionConversationMessage,
): Extract<ExecutionServerCommand, { type: "message.dispatch" }> {
  return {
    type: "message.dispatch",
    commandId,
    threadId,
    messageId: message.id,
    steerFollowUpOfRunId: run.id,
    modelSelection: run.modelSelection,
    text: message.text,
    ...(message.context ? { context: message.context } : {}),
    attachments: message.attachments,
    ...(message.delegatedCompletion === undefined
      ? {}
      : { delegatedCompletion: message.delegatedCompletion }),
    ...(message.notification === undefined ? {} : { notification: message.notification }),
    dispatchMode: { type: "queue_after_active" },
    createdBy: message.createdBy,
    creationSource: message.creationSource,
    ...(message.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
    ...(message.linkedSender === undefined ? {} : { linkedSender: message.linkedSender }),
  };
}

export function bindingQueueBarrier(
  projection: Pick<ExecutionThreadProjection, "thread" | "runs" | "turnItems">,
) {
  const { thread, runs, turnItems } = projection;
  if (thread.archivedAt !== null || thread.deletedAt !== null) {
    return { reason: "inactive", run: undefined } as const;
  }
  if (hasUserStopHold(thread)) {
    return {
      reason: "user_stop",
      run: runs.find((run) => run.id === thread.queuePause?.hold?.runId),
    } as const;
  }
  const active = runs.find(isActiveRun);
  if (active !== undefined) return { reason: "active", run: active } as const;
  const worktree = unresolvedWorktreeRun(projection);
  if (worktree !== undefined) return { reason: "worktree", run: worktree } as const;
  const steer = turnItems.find(pendingUnreadSteer);
  if (steer !== undefined) {
    return { reason: "unread_steer", run: runs.find((run) => run.id === steer.runId) } as const;
  }
}

type QueueEvidence = Pick<ExecutionThreadProjection, "runs" | "turnItems" | "providerSessions"> & {
  readonly messages: ReadonlyArray<Pick<ExecutionConversationMessage, "id">>;
};

export function limitingProviderRun(
  projection: Omit<QueueEvidence, "messages">,
  providerId: ExecutionRun["providerInstanceId"],
  now: DateTime.Utc | undefined,
) {
  let latestSession: QueueEvidence["providerSessions"][number] | undefined;
  for (const session of projection.providerSessions) {
    if (
      session.providerInstanceId === providerId &&
      (latestSession === undefined ||
        DateTime.isGreaterThan(session.updatedAt, latestSession.updatedAt))
    ) {
      latestSession = session;
    }
  }
  const run = usageLimitBlockedRun(
    projection.runs.filter((run) => run.providerInstanceId === providerId),
    projection.turnItems,
    latestSession?.lastError ?? null,
  );
  if (run === null) return;
  const resetAt = latestRootProviderFailure(run, projection.turnItems)?.resetAt;
  const resetMs = resetAt == null ? NaN : Date.parse(resetAt);
  if (now !== undefined && Number.isFinite(resetMs)) {
    return resetMs > DateTime.toEpochMillis(now) ? run : undefined;
  }
  return latestExecutedRun(projection.runs)?.id === run.id ? run : undefined;
}

/** An unknown row remains a FIFO fence until its evidence can be read. */
export function* queuedRunCandidates(projection: QueueEvidence, now: DateTime.Utc | undefined) {
  const messages = new Set(projection.messages.map((message) => message.id));
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const limitedProviders = new Map<ExecutionRun["providerInstanceId"], boolean>();
  for (const run of queuedRunsInDeliveryOrder(projection)) {
    if (run.queueHeld === true) continue;
    const providerId = run.modelSelection.instanceId;
    let limited = limitedProviders.get(providerId);
    if (limited === undefined) {
      limited = limitingProviderRun(projection, providerId, now) !== undefined;
      limitedProviders.set(providerId, limited);
    }
    if (limited) continue;
    const dependency =
      run.steerWhenReadyRunId === undefined ? undefined : runs.get(run.steerWhenReadyRunId);
    if (dependency !== undefined && (dependency.status === "queued" || isActiveRun(dependency))) {
      continue;
    }
    if (
      !messages.has(run.userMessageId) ||
      (run.steerWhenReadyRunId !== undefined && dependency === undefined) ||
      run.providerInstanceId !== providerId ||
      run.rootNodeId === null ||
      run.activeAttemptId === null ||
      run.providerThreadId === null
    ) {
      yield { run, executable: false } as const;
      return;
    }
    yield { run, executable: true } as const;
  }
}

export function queueDispositionBlockReason(
  command: Extract<ExecutionServerCommand, { readonly type: "queued-run.start" | "queue.resume" }>,
  projection: Pick<
    ExecutionThreadProjection,
    "thread" | "runs" | "turnItems" | "providerSessions" | "messages"
  >,
  nextRun: ExecutionRun | undefined,
): string | undefined {
  if (command.type === "queued-run.start") {
    const message = projection.messages.find(
      (candidate) => candidate.id === nextRun?.userMessageId,
    );
    if (
      projection.thread.queuePause?.hold != null ||
      nextRun === undefined ||
      nextRun.id !== command.runId ||
      message === undefined ||
      message.delegatedCompletion !== undefined ||
      message.notification !== undefined ||
      projection.runs.some(isActiveRun)
    ) {
      return "Only the first queued user message can start in an unpaused, idle thread.";
    }
  }
  const providerId =
    nextRun === undefined
      ? projection.thread.providerInstanceId
      : nextRun.modelSelection.instanceId;
  if (limitingProviderRun(projection, providerId, undefined) !== undefined) {
    return "Continue the limited thread before resuming its queue.";
  }
  if (unresolvedWorktreeRun(projection) !== undefined) {
    return "Retry worktree setup or choose a workspace before resuming the queue.";
  }
  return undefined;
}

export function unattendedHoldsToRelease(
  projection: Pick<ExecutionThreadProjection, "thread" | "runs" | "messages" | "turnItems">,
  held: ReadonlyArray<ExecutionRun>,
  completedRunId: RunId,
): ReadonlyArray<ExecutionRun> {
  // Newest ended run completing is past the hold; a started successor is queue drain, not overtake.
  if (
    projection.thread.queuePause?.hold != null ||
    latestExecutedRun(projection.runs.filter((run) => run.completedAt !== null))?.id !==
      completedRunId ||
    projection.turnItems.some(
      (item) => item.type === "run_interrupt_request" && item.runId === completedRunId,
    ) ||
    unresolvedWorktreeRun(projection) !== undefined
  )
    return [];
  const { messages } = projection;
  const unattended = new Set(
    messages.filter((message) => message.createdBy !== "user").map((message) => message.id),
  );
  return held.filter((run) => unattended.has(run.userMessageId));
}
