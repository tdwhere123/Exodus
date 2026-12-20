import {
  isDeliveredProviderTurn,
  latestProviderTurnForAttempt,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2ContextSourcePoint,
  type OrchestrationV2ContextTransfer,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import { monitorUpdateRunIds } from "@exodus/provider-core/server/subagentProjection";
import { runRanAfter } from "@exodus/shared/orchestrationV2ThreadError";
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
import { mapDispatchError } from "../../../kernel/commandErrors.ts";

export class StrictNativeForkRequested extends Context.Reference<boolean>(
  "@exodus/server/execution/engine/commands/thread/contextTransferState/StrictNativeForkRequested",
  { defaultValue: () => false },
) {}

export function latestStableRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | null {
  return (
    projection.runs
      .filter((run) => run.status === "completed" && run.checkpointId !== null)
      .toSorted((left, right) => right.ordinal - left.ordinal)[0] ?? null
  );
}

export function runForSourcePoint(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "checkpoints">,
  sourcePoint: Extract<
    OrchestrationV2Command,
    { readonly type: "thread.fork" | "thread.merge_back" }
  >["sourcePoint"],
): OrchestrationV2Run | null {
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
  readonly runsFloor?: OrchestrationV2Run | undefined;
};

export function ranSince(run: OrchestrationV2Run, floor: OrchestrationV2Run): boolean {
  return run.id === floor.id || runRanAfter(run, floor);
}

/** The walk back to a report is exact when it stops at a run that ran since the floor. */
export function reportRunsRead(
  controls: DelegatedChildControls,
  run: OrchestrationV2Run,
  reportRuns: ReadonlyArray<OrchestrationV2Run>,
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
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderThread | undefined {
  return run.providerThreadId === null
    ? undefined
    : projection.providerThreads.find((candidate) => candidate.id === run.providerThreadId);
}

export function providerTurnForRun(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "attempts">,
  run: OrchestrationV2Run,
): OrchestrationV2ProviderTurn | undefined {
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
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "providerTurns" | "attempts"
  >,
  run: OrchestrationV2Run,
): OrchestrationV2ContextSourcePoint {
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
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread">,
): OrchestrationV2ContextTransfer | undefined {
  return projection.contextTransfers.find(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.status === "pending",
  );
}

export const isStrictForkDispatch = Effect.fn("Orchestrator.isStrictForkDispatch")(function* (
  command: Pick<
    Extract<OrchestrationV2Command, { type: "message.dispatch" }>,
    "commandId" | "type" | "threadId"
  >,
  thread: OrchestrationV2AppThread,
  pendingForkTransfer: OrchestrationV2ContextTransfer | undefined,
  sourceProjection: Pick<OrchestrationV2ThreadProjection, "thread"> | null,
  sourceRun: OrchestrationV2Run | null,
  sourceProviderThread: OrchestrationV2ProviderThread | undefined,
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
    OrchestrationV2ThreadProjection,
    "runs" | "attempts" | "providerTurns" | "providerThreads"
  > | null,
  transfer: OrchestrationV2ContextTransfer | undefined,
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
  transfer: OrchestrationV2ContextTransfer,
  runId: RunId,
  providerInstanceId: ProviderInstanceId,
  now: DateTime.Utc,
): Omit<OrchestrationV2DomainEvent, "id"> {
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

export const mergeBackReservationHeld = (status: OrchestrationV2Run["status"]) =>
  status === "queued" || status === "starting" || status === "preparing";

export function pendingMergeBackTransfersForThread(
  projection: Pick<OrchestrationV2ThreadProjection, "contextTransfers" | "thread"> &
    Partial<Pick<OrchestrationV2ThreadProjection, "runs">>,
): ReadonlyArray<OrchestrationV2ContextTransfer> {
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

function mergeBackEventScope(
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
  const transfer = projection.contextTransfers.find(
    (candidate) =>
      candidate.type === "merge_back" &&
      candidate.status === "pending" &&
      candidate.targetRunId === queuedRun.id,
  );
  if (transfer === undefined || contextHandoffId === null) return [];
  return [
    {
      type: "context-transfer.updated",
      ...mergeBackEventScope(queuedRun, now),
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
  const scope = mergeBackEventScope(run, now);
  const events: Array<Omit<OrchestrationV2DomainEvent, "id">> = [];
  const transfer = projection.contextTransfers.find(
    (candidate) =>
      candidate.type === "merge_back" &&
      candidate.status === "pending" &&
      candidate.targetRunId === run.id,
  );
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

export function mergeBackSourceThreadIds(
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): ReadonlySet<OrchestrationV2ContextTransfer["sourceThreadId"]> {
  return new Set(transfers.map((transfer) => transfer.sourceThreadId));
}

export function latestContextTransfer(
  transfers: ReadonlyArray<OrchestrationV2ContextTransfer>,
): OrchestrationV2ContextTransfer | undefined {
  return transfers.reduce<OrchestrationV2ContextTransfer | undefined>((latest, transfer) => {
    if (latest === undefined) {
      return transfer;
    }
    return DateTime.toEpochMillis(transfer.updatedAt) >= DateTime.toEpochMillis(latest.updatedAt)
      ? transfer
      : latest;
  }, undefined);
}

export function appendContextHandoffId(
  handoffIds: OrchestrationV2ProviderThread["handoffIds"],
  handoffId: OrchestrationV2ContextHandoff["id"] | null,
): OrchestrationV2ProviderThread["handoffIds"] {
  return handoffId === null ? handoffIds : Array.from(new Set([...handoffIds, handoffId]));
}

/** The provider thread a message continues: the active one, unless a fresh-session schedule run started it or it predates the latest fresh start. */
export function conversationProviderThread(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
): OrchestrationV2ProviderThread | undefined {
  const startedByScheduledFreshRun = (providerThread: OrchestrationV2ProviderThread) =>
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
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "thread" | "providerThreads" | "runs" | "turnItems"
  >,
  message: Pick<OrchestrationV2ConversationMessage, "notification" | "delegatedCompletion">,
  freshContext: boolean,
): OrchestrationV2ProviderThread | undefined {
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
  providerThread: Pick<OrchestrationV2ProviderThread, "firstRunOrdinal">,
  boundary: number,
): boolean {
  return (
    boundary > 0 &&
    (providerThread.firstRunOrdinal === null || providerThread.firstRunOrdinal < boundary)
  );
}

/** A provider that hosts one native thread per session keeps the old conversation alive otherwise. */
export function sessionsReleasedByFreshContext(
  projection: Pick<OrchestrationV2ThreadProjection, "providerSessions">,
  activeProviderThread: OrchestrationV2ProviderThread | undefined,
): ReadonlyArray<OrchestrationV2ProviderSession> {
  const sessionId = activeProviderThread?.providerSessionId ?? null;
  return projection.providerSessions.filter(
    (session) =>
      session.id === sessionId &&
      session.status !== "stopped" &&
      session.status !== "error" &&
      !session.capabilities.sessions.supportsMultipleProviderThreadsPerSession,
  );
}

export function uniqueSessions(
  sessions: ReadonlyArray<OrchestrationV2ProviderSession>,
): ReadonlyArray<OrchestrationV2ProviderSession> {
  return Array.from(new Map(sessions.map((session) => [session.id, session])).values());
}

export function rootProviderThreadsForProvider(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "providerThreads" | "thread" | "runs" | "turnItems"
  >,
  providerInstanceId: ModelSelection["instanceId"],
): ReadonlyArray<OrchestrationV2ProviderThread> {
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

export function isHandoffSourceRun(run: OrchestrationV2Run): boolean {
  return (
    run.status === "completed" ||
    run.status === "failed" ||
    run.status === "interrupted" ||
    // A queued request cancelled before it started never reached any provider.
    (run.status === "cancelled" && run.startedAt !== null)
  );
}

export function lastDeliveredRunForProviderThread(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerTurns">,
  providerThreadId: OrchestrationV2ProviderThread["id"],
): OrchestrationV2Run | undefined {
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
