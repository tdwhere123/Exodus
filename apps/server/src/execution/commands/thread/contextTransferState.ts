import {
  isDeliveredProviderTurn,
  latestProviderTurnForAttempt,
  type ModelSelection,
  type ExecutionAppThread,
  type ExecutionCommand,
  type ExecutionContextHandoff,
  type ExecutionContextSourcePoint,
  type ExecutionContextTransfer,
  type ExecutionConversationMessage,
  type ExecutionDomainEvent,
  type ExecutionProviderThread,
  type ExecutionProviderTurn,
  type ExecutionRun,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import type { ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import { monitorUpdateRunIds } from "@exodus/provider-core/server/subagentProjection";
import { runRanAfter } from "@exodus/shared/executionThreadError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  contextBoundaryOrdinal,
  isScheduledFreshRun,
} from "../../policy/messages/contextBoundary.ts";
import type { ProjectionRecords } from "../../projection/ProjectionStore.ts";

import { strictForkCutForTransfer } from "../../continuity/ThreadForkService.ts";
import {
  type CommandPolicyV2,
  forkBindingMismatch,
  StrictNativeForkUnavailableError,
} from "../../policy/CommandPolicy.ts";
import { mapDispatchError } from "../../kernel/commandErrors.ts";

export class StrictNativeForkRequested extends Context.Reference<boolean>(
  "@exodus/server/execution/commands/thread/contextTransferState/StrictNativeForkRequested",
  { defaultValue: () => false },
) {}

export function latestStableRun(
  projection: Pick<ExecutionThreadProjection, "runs">,
): ExecutionRun | null {
  return (
    projection.runs
      .filter((run) => run.status === "completed" && run.checkpointId !== null)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null
  );
}

export function runForSourcePoint(
  projection: Pick<ExecutionThreadProjection, "runs" | "checkpoints">,
  sourcePoint: Extract<
    ExecutionCommand,
    { readonly type: "thread.fork" | "thread.merge_back" }
  >["sourcePoint"],
): ExecutionRun | null {
  switch (sourcePoint.type) {
    case "latest_stable":
      return latestStableRun(projection);
    case "run":
      return projection.runs.find((run) => run.id === sourcePoint.runId) ?? null;
    case "checkpoint": {
      const checkpoint = projection.checkpoints.find(
        (candidate) => candidate.id === sourcePoint.checkpointId,
      );
      return checkpoint?.runId === null || checkpoint === undefined
        ? null
        : (projection.runs.find((run) => run.id === checkpoint.runId) ?? null);
    }
  }
}

export type DelegatedChildControls = ProjectionRecords<
  "runs" | "messages" | "subagents" | "providerThreads"
> & {
  /** Set when `runs` holds only what ran since this run, plus older unfinished and task runs. */
  readonly runsFloor?: ExecutionRun | undefined;
};

export function ranSince(run: ExecutionRun, floor: ExecutionRun): boolean {
  return run.id === floor.id || runRanAfter(run, floor);
}

/** The walk back to a report is exact when it stops at a run that ran since the floor. */
export function reportRunsRead(
  controls: DelegatedChildControls,
  run: ExecutionRun,
  reportRuns: ReadonlyArray<ExecutionRun>,
): boolean {
  const floor = controls.runsFloor;
  if (floor === undefined || run.status !== "completed") return true;
  const oldest = reportRuns.at(-1) ?? run;
  if (!ranSince(oldest, floor)) return false;
  const monitorRuns = monitorUpdateRunIds(controls.messages);
  return controls.runs.some(
    (candidate) =>
      candidate.id !== run.id &&
      candidate.startedAt !== null &&
      candidate.status !== "rolled_back" &&
      !monitorRuns.has(candidate.id) &&
      runRanAfter(oldest, candidate) &&
      ranSince(candidate, floor),
  );
}

export function providerThreadForRun(
  projection: Pick<ExecutionThreadProjection, "providerThreads">,
  run: ExecutionRun,
): ExecutionProviderThread | undefined {
  return run.providerThreadId === null
    ? undefined
    : projection.providerThreads.find((candidate) => candidate.id === run.providerThreadId);
}

export function providerTurnForRun(
  projection: Pick<ExecutionThreadProjection, "providerTurns" | "attempts">,
  run: ExecutionRun,
): ExecutionProviderTurn | undefined {
  if (run.activeAttemptId === null) {
    return undefined;
  }
  const latest = latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId);
  if (latest !== undefined) {
    return latest;
  }
  const namedTurnId = projection.attempts.find(
    (candidate) => candidate.id === run.activeAttemptId,
  )?.providerTurnId;
  return namedTurnId === undefined || namedTurnId === null
    ? undefined
    : projection.providerTurns.find((turn) => turn.id === namedTurnId);
}

export function contextSourcePointForRun(
  projection: Pick<
    ExecutionThreadProjection,
    "thread" | "providerThreads" | "providerTurns" | "attempts"
  >,
  run: ExecutionRun,
): ExecutionContextSourcePoint {
  const providerThread = providerThreadForRun(projection, run);
  const providerTurn = providerTurnForRun(projection, run);
  return {
    threadId: projection.thread.id,
    runId: run.id,
    ...(run.checkpointId === null ? {} : { checkpointId: run.checkpointId }),
    ...(providerThread?.nativeThreadRef === null || providerThread?.nativeThreadRef === undefined
      ? {}
      : { providerThreadRef: providerThread.nativeThreadRef }),
    ...(providerTurn?.nativeTurnRef === null || providerTurn?.nativeTurnRef === undefined
      ? {}
      : { providerTurnRef: providerTurn.nativeTurnRef }),
  };
}

export function pendingForkTransferForThread(
  projection: Pick<ExecutionThreadProjection, "contextTransfers" | "thread">,
): ExecutionContextTransfer | undefined {
  return projection.contextTransfers.find(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.status === "pending",
  );
}

export const isStrictForkDispatch = Effect.fn("Orchestrator.isStrictForkDispatch")(function* (
  command: Pick<
    Extract<ExecutionCommand, { type: "message.dispatch" }>,
    "commandId" | "type" | "threadId"
  >,
  thread: ExecutionAppThread,
  pendingForkTransfer: ExecutionContextTransfer | undefined,
  sourceProjection: Pick<ExecutionThreadProjection, "thread"> | null,
  sourceRun: ExecutionRun | null,
  sourceProviderThread: ExecutionProviderThread | undefined,
  commandPolicy: Pick<CommandPolicyV2["Service"], "readForkBindings">,
) {
  const bindings =
    pendingForkTransfer === undefined
      ? []
      : yield* commandPolicy
          .readForkBindings(pendingForkTransfer.sourceThreadId, command.threadId)
          .pipe(mapDispatchError(command));
  const strict =
    pendingForkTransfer !== undefined &&
    (pendingForkTransfer.basePoint !== null || bindings.length > 0);
  if (strict) {
    const mismatch = forkBindingMismatch(
      bindings,
      pendingForkTransfer.sourceThreadId,
      command.threadId,
      true,
    );
    const reason =
      mismatch ??
      (sourceProjection?.thread.projectId !== thread.projectId
        ? "cross_project_requires_summary_continuation"
        : sourceRun?.status !== "completed" || sourceRun.completedAt === null
          ? "unclosed_cut_point"
          : sourceProviderThread === undefined ||
              pendingForkTransfer.sourceProviderInstanceId === null
            ? "missing_native_session"
            : strictForkCutForTransfer(pendingForkTransfer) === undefined
              ? "unprovable_session_boundary"
              : undefined);
    if (reason !== undefined) {
      return yield* mapDispatchError(command)(
        Effect.fail(new StrictNativeForkUnavailableError({ reason })),
      );
    }
  }
  return strict;
});

export function forkSourceForTransfer(
  source: Pick<
    ExecutionThreadProjection,
    "runs" | "attempts" | "providerTurns" | "providerThreads"
  > | null,
  transfer: ExecutionContextTransfer | undefined,
) {
  const runId = transfer?.sourcePoint.runId;
  const sourceRun =
    runId === undefined ? null : (source?.runs.find(({ id }) => id === runId) ?? null);
  if (source === null || sourceRun === null) {
    return {
      sourceRun,
      sourceProviderThread: undefined,
      sourceProviderTurn: undefined,
      sourceProviderTurnId: undefined,
    };
  }
  const sourceProviderThread = providerThreadForRun(source, sourceRun);
  const sourceProviderTurn = providerTurnForRun(source, sourceRun);
  const sourceProviderTurnId =
    sourceProviderTurn?.id ??
    source.attempts.find(({ id }) => id === sourceRun.activeAttemptId)?.providerTurnId ??
    undefined;
  return { sourceRun, sourceProviderThread, sourceProviderTurn, sourceProviderTurnId };
}

/** A fork transfer still pending when a fresh run starts would bring the parent's context back. */
export function forkTransferSupersededEvent(
  transfer: ExecutionContextTransfer,
  runId: RunId,
  providerInstanceId: ProviderInstanceId,
  now: DateTime.Utc,
): Omit<ExecutionDomainEvent, "id"> {
  return {
    type: "context-transfer.updated",
    threadId: transfer.targetThreadId,
    runId,
    providerInstanceId,
    occurredAt: now,
    payload: {
      ...transfer,
      status: "superseded",
      error: "Superseded by a fresh session.",
      updatedAt: now,
    },
  };
}

export const mergeBackReservationHeld = (status: ExecutionRun["status"]) =>
  status === "queued" || status === "starting" || status === "preparing";

export function pendingMergeBackTransfersForThread(
  projection: Pick<ExecutionThreadProjection, "contextTransfers" | "thread"> &
    Partial<Pick<ExecutionThreadProjection, "runs">>,
): ReadonlyArray<ExecutionContextTransfer> {
  return projection.contextTransfers.filter((transfer) => {
    if (
      transfer.type !== "merge_back" ||
      transfer.targetThreadId !== projection.thread.id ||
      transfer.status !== "pending"
    ) {
      return false;
    }
    if (transfer.targetRunId === null) return true;
    const reserved = (projection.runs ?? []).find((run) => run.id === transfer.targetRunId);
    return reserved === undefined || !mergeBackReservationHeld(reserved.status);
  });
}

export function mergeBackSourceThreadIds(
  transfers: ReadonlyArray<ExecutionContextTransfer>,
): ReadonlySet<ExecutionContextTransfer["sourceThreadId"]> {
  return new Set(transfers.map((transfer) => transfer.sourceThreadId));
}

export function latestContextTransfer(
  transfers: ReadonlyArray<ExecutionContextTransfer>,
): ExecutionContextTransfer | undefined {
  return transfers.reduce<ExecutionContextTransfer | undefined>((latest, transfer) => {
    if (latest === undefined) {
      return transfer;
    }
    return DateTime.toEpochMillis(transfer.updatedAt) >= DateTime.toEpochMillis(latest.updatedAt)
      ? transfer
      : latest;
  }, undefined);
}

export function appendContextHandoffId(
  handoffIds: ExecutionProviderThread["handoffIds"],
  handoffId: ExecutionContextHandoff["id"] | null,
): ExecutionProviderThread["handoffIds"] {
  return handoffId === null ? handoffIds : Array.from(new Set([...handoffIds, handoffId]));
}

/** The provider thread a message continues: the active one, unless a fresh-session schedule run started it or it predates the latest fresh start. */
export function conversationProviderThread(
  projection: Pick<ExecutionThreadProjection, "thread" | "providerThreads" | "runs" | "turnItems">,
): ExecutionProviderThread | undefined {
  const startedByScheduledFreshRun = (providerThread: ExecutionProviderThread) =>
    projection.runs.some(
      (run) =>
        run.ordinal === providerThread.firstRunOrdinal &&
        isScheduledFreshRun(run, projection.turnItems),
    );
  const active = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (active === undefined) return active;
  const boundary = contextBoundaryOrdinal(projection);
  // A pre-clear session that is still alive (background work) can become active again on its updates.
  if (!startedByScheduledFreshRun(active) && !providerThreadPredatesBoundary(active, boundary)) {
    return active;
  }
  return (
    projection.providerThreads
      .filter(
        (candidate) =>
          candidate.appThreadId === projection.thread.id &&
          candidate.ownerNodeId === null &&
          candidate.lastRunOrdinal !== null &&
          !providerThreadPredatesBoundary(candidate, boundary) &&
          !startedByScheduledFreshRun(candidate),
      )
      .toSorted((left, right) => (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0))[0] ??
    active
  );
}

/** Wakes and fresh starts act on the active session; a message continues the conversation. */
export function dispatchProviderThread(
  projection: Pick<ExecutionThreadProjection, "thread" | "providerThreads" | "runs" | "turnItems">,
  message: Pick<ExecutionConversationMessage, "notification" | "delegatedCompletion">,
  freshContext: boolean,
): ExecutionProviderThread | undefined {
  return freshContext ||
    message.notification !== undefined ||
    message.delegatedCompletion !== undefined
    ? projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      )
    : conversationProviderThread(projection);
}

/** Threads with no started run (imported, or reserved by another queued run) never cross it. */
export function providerThreadPredatesBoundary(
  providerThread: Pick<ExecutionProviderThread, "firstRunOrdinal">,
  boundary: number,
): boolean {
  return (
    boundary > 0 &&
    (providerThread.firstRunOrdinal === null || providerThread.firstRunOrdinal < boundary)
  );
}

export function rootProviderThreadsForProvider(
  projection: Pick<ExecutionThreadProjection, "providerThreads" | "thread" | "runs" | "turnItems">,
  providerInstanceId: ModelSelection["instanceId"],
): ReadonlyArray<ExecutionProviderThread> {
  const boundary = contextBoundaryOrdinal(projection);
  return projection.providerThreads
    .filter(
      (providerThread) =>
        providerThread.providerInstanceId === providerInstanceId &&
        providerThread.appThreadId === projection.thread.id &&
        providerThread.ownerNodeId === null &&
        !providerThreadPredatesBoundary(providerThread, boundary),
    )
    .toSorted(
      (left, right) =>
        (right.lastRunOrdinal ?? 0) - (left.lastRunOrdinal ?? 0) ||
        DateTime.toEpochMillis(right.updatedAt) - DateTime.toEpochMillis(left.updatedAt),
    );
}

export function isHandoffSourceRun(run: ExecutionRun): boolean {
  return (
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "interrupted" ||
    // A queued request cancelled before it started never reached any provider.
    (run.status === "cancelled" && run.startedAt !== null)
  );
}

export function lastDeliveredRunForProviderThread(
  projection: Pick<ExecutionThreadProjection, "runs" | "providerTurns">,
  providerThreadId: ExecutionProviderThread["id"],
): ExecutionRun | undefined {
  return projection.runs.findLast(
    (run) =>
      isHandoffSourceRun(run) &&
      run.providerThreadId === providerThreadId &&
      (run.status === "completed" ||
        projection.providerTurns.some(
          (turn) => turn.runAttemptId === run.activeAttemptId && isDeliveredProviderTurn(turn),
        )),
  );
}
