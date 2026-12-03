import type {
  OrchestrationV2Run,
  OrchestrationV2ShellThreadStatus,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import { backgroundWorkHoldsCompletion } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

import type { ThreadManagementTerminalRunStatus } from "./threadManagementTypes.ts";

export const LIVE_LISTED_THREAD_STATUSES: ReadonlySet<OrchestrationV2ShellThreadStatus> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export function listedShellStatus(
  shell: OrchestrationV2ThreadShell,
): OrchestrationV2ShellThreadStatus {
  if (shell.activityRunStatus != null) return shell.activityRunStatus;
  if (shell.status === "failed") return shell.status;
  return backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
    ? "waiting"
    : shell.status;
}

export function threadIsSettled(
  thread: Pick<OrchestrationV2ThreadShell, "settledOverride">,
): boolean {
  return thread.settledOverride === "settled";
}

export function shellIsSnoozed(
  thread: Pick<
    OrchestrationV2ThreadShell,
    "snoozedUntil" | "snoozedAt" | "latestRunCompletedAt" | "status" | "pendingRuntimeRequest"
  >,
  nowMs: number,
): boolean {
  const until = thread.snoozedUntil == null ? null : DateTime.toEpochMillis(thread.snoozedUntil);
  if (until === null || until <= nowMs) return false;
  const snoozedAt = thread.snoozedAt == null ? null : DateTime.toEpochMillis(thread.snoozedAt);
  if (
    thread.pendingRuntimeRequest !== null &&
    (thread.pendingRuntimeRequest.kind !== "user_input" ||
      snoozedAt === null ||
      DateTime.toEpochMillis(thread.pendingRuntimeRequest.createdAt) > snoozedAt)
  ) {
    return false;
  }
  const completedAt =
    thread.latestRunCompletedAt == null
      ? null
      : DateTime.toEpochMillis(thread.latestRunCompletedAt);
  return !(
    thread.status === "failed" &&
    (snoozedAt === null || (completedAt !== null && completedAt > snoozedAt))
  );
}

export function isHumanRuntimeRequestItem(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "user_input_request" ||
    item.type === "approval_request" ||
    (item.type === "user_message" && item.messageId.startsWith("async-answer:"))
  );
}

export const ACTIVE_RUN_STATUSES = [
  "preparing",
  "starting",
  "running",
  "waiting",
] as const satisfies ReadonlyArray<OrchestrationV2Run["status"]>;

export function isActiveRun(run: OrchestrationV2Run): boolean {
  return (ACTIVE_RUN_STATUSES as ReadonlyArray<OrchestrationV2Run["status"]>).includes(run.status);
}

export function isTerminalRunStatus(
  status: OrchestrationV2Run["status"],
): status is ThreadManagementTerminalRunStatus {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

export function latestRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestRestartContinuation(
  runs: ReadonlyArray<OrchestrationV2Run>,
  run: OrchestrationV2Run,
): OrchestrationV2Run {
  let current = run;
  for (let hops = 0; hops < runs.length; hops++) {
    const next = runs.find((candidate) => candidate.restartContinuationOfRunId === current.id);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

export function latestActiveRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestSteerableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
): OrchestrationV2Run | undefined {
  return projection.runs
    .filter(
      (run) =>
        run.status === "running" &&
        run.activeAttemptId !== null &&
        projection.providerTurns.some(
          (turn) => turn.runAttemptId === run.activeAttemptId && turn.status === "running",
        ),
    )
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}
