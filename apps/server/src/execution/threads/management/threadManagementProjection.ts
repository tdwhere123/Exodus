import type {
  ExecutionRun,
  ExecutionShellThreadStatus,
  ExecutionThreadProjection,
  ExecutionThreadShell,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import { backgroundWorkHoldsCompletion } from "@exodus/shared/executionPendingBackgroundWork";
import * as DateTime from "effect/DateTime";

export const LIVE_LISTED_THREAD_STATUSES: ReadonlySet<ExecutionShellThreadStatus> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export function listedShellStatus(shell: ExecutionThreadShell): ExecutionShellThreadStatus {
  if (shell.activityRunStatus != null) return shell.activityRunStatus;
  if (shell.status === "failed") return shell.status;
  return backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])
    ? "waiting"
    : shell.status;
}

export function threadIsSettled(thread: Pick<ExecutionThreadShell, "settledOverride">): boolean {
  return thread.settledOverride === "settled";
}

export function shellIsSnoozed(
  thread: Pick<
    ExecutionThreadShell,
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

export function isHumanRuntimeRequestItem(item: ExecutionTurnItem): boolean {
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
] as const satisfies ReadonlyArray<ExecutionRun["status"]>;

function isActiveRun(run: ExecutionRun): boolean {
  return (ACTIVE_RUN_STATUSES as ReadonlyArray<ExecutionRun["status"]>).includes(run.status);
}

export function latestRun(
  projection: Pick<ExecutionThreadProjection, "runs">,
): ExecutionRun | undefined {
  return projection.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestRestartContinuation(
  runs: ReadonlyArray<ExecutionRun>,
  run: ExecutionRun,
): ExecutionRun {
  let current = run;
  for (let hops = 0; hops < runs.length; hops++) {
    const next = runs.find((candidate) => candidate.restartContinuationOfRunId === current.id);
    if (next === undefined) break;
    current = next;
  }
  return current;
}

export function latestActiveRun(
  projection: Pick<ExecutionThreadProjection, "runs">,
): ExecutionRun | undefined {
  return projection.runs
    .filter(isActiveRun)
    .toSorted((left, right) => right.ordinal - left.ordinal)[0];
}

export function latestSteerableRun(
  projection: Pick<ExecutionThreadProjection, "runs" | "providerTurns">,
): ExecutionRun | undefined {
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
