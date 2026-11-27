import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  usageLimitBlockedRun,
} from "@exodus/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";

import { isActiveRun } from "./CommandPolicy.ts";
import { queuedRunsInDeliveryOrder } from "./QueuedRunOrder.ts";

export const hasUserStopHold = (thread: Pick<OrchestrationV2AppThread, "queuePause">) =>
  thread.queuePause?.hold != null;

export function unresolvedWorktreeRun(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
) {
  if (projection.thread.worktreePath !== null) return;
  return projection.runs.findLast(
    (run) =>
      (run.status === "failed" || run.status === "interrupted") &&
      run.startedAt === null &&
      run.workspacePreparation?.type === "worktree",
  );
}

export function pendingUnreadSteer(
  item: OrchestrationV2ThreadProjection["turnItems"][number],
) {
  return (
    item.type === "user_message" &&
    item.status === "pending" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
  );
}

export function bindingQueueBarrier(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "turnItems">,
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

type QueueEvidence = Pick<
  OrchestrationV2ThreadProjection,
  "runs" | "turnItems" | "providerSessions"
> & {
  readonly messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "id">>;
};

export function limitingProviderRun(
  projection: Omit<QueueEvidence, "messages">,
  providerId: OrchestrationV2Run["providerInstanceId"],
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
  const limitedProviders = new Map<OrchestrationV2Run["providerInstanceId"], boolean>();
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
