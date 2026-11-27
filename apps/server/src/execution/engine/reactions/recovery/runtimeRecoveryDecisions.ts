import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type * as DateTime from "effect/DateTime";
import type * as ProjectionStore from "../../projection/ProjectionStore.ts";

export const MAX_RESENDS = 3;
export function nonterminalRuns(projection: ProjectionStore.ProjectionRuntimeRecoveryState) {
  return projection.runs.filter((run) => {
    const status: string = run.status;
    return (
      status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting"
    );
  });
}

export function isBackgroundCapableTurnItemType(type: string): boolean {
  return type === "command_execution" || type === "dynamic_tool" || type === "subagent";
}

export function isNonterminalTurnItemStatus(status: string): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

/**
 * A delegate_task child. Its own thread is reconciled and continued on its own
 * (here, or in the linked environment it runs in) and reports back through
 * the app, so it is not provider background work.
 */
export function isAppOwnedDelegation(task: {
  readonly origin: OrchestrationV2Subagent["origin"];
}): boolean {
  return task.origin === "app_owned";
}

export function isAppOwnedDelegationItem(
  item: OrchestrationV2ThreadProjection["turnItems"][number],
): boolean {
  return item.type === "subagent" && isAppOwnedDelegation(item);
}

export function providerThreadHasPendingBackgroundTasks(
  providerThread: OrchestrationV2ThreadProjection["providerThreads"][number],
): boolean {
  return (providerThread.pendingBackgroundTasks?.length ?? 0) > 0;
}

export function resolveStaleBackgroundItemProviderInstanceId(
  item: OrchestrationV2ThreadProjection["turnItems"][number],
  projection: ProjectionStore.ProjectionRuntimeRecoveryState,
): OrchestrationV2ThreadProjection["thread"]["providerInstanceId"] {
  if (item.runId !== null) {
    const run = projection.runs.find((candidate) => candidate.id === item.runId);
    if (run !== undefined) {
      return run.providerInstanceId;
    }
  }
  if (item.type === "subagent") {
    return item.providerInstanceId;
  }
  if (item.providerThreadId !== null && item.providerThreadId !== undefined) {
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === item.providerThreadId,
    );
    if (providerThread !== undefined) {
      return providerThread.providerInstanceId;
    }
  }
  return projection.providerThreads[0]?.providerInstanceId ?? projection.thread.providerInstanceId;
}

export const cancelledItem = (
  item: OrchestrationV2ThreadProjection["turnItems"][number],
  now: DateTime.Utc,
): OrchestrationV2ThreadProjection["turnItems"][number] =>
  item.type === "secret_request" && item.secretStatus === "pending"
    ? { ...item, status: "cancelled", secretStatus: "cancelled", completedAt: now, updatedAt: now }
    : {
        ...item,
        ...("streaming" in item ? { streaming: false } : {}),
        status: "cancelled",
        completedAt: now,
        updatedAt: now,
      };

export type RecoverySession =
  ProjectionStore.ProjectionRuntimeRecoveryState["providerSessions"][number];
/** Shared sessions stop on their first recovered thread; later threads still decide wakes from pre-recovery liveness. */
export const sessionsLiveAtStart = (
  projection: ProjectionStore.ProjectionRuntimeRecoveryState,
  stoppedThisPass: ReadonlyMap<string, RecoverySession>,
) => {
  const sessions = new Map(projection.providerSessions.map((session) => [session.id, session]));
  for (const providerThread of projection.providerThreads) {
    const stopped =
      providerThread.providerSessionId === null
        ? undefined
        : stoppedThisPass.get(providerThread.providerSessionId);
    if (stopped !== undefined) sessions.set(stopped.id, stopped);
  }
  return [...sessions.values()];
};
