import { restartContinuationEffectId } from "../../outbox/effectRequests.ts";
import {
  CommandId,
  type NodeId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  ExecutionContextTransfer,
  ExecutionRun,
  ExecutionServerCommand,
  ExecutionSubagent,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import {
  delegatedTaskReportRuns,
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@exodus/provider-core/server/subagentProjection";
import { runRanAfter } from "@exodus/shared/executionThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { ExecutionOutbox } from "../../outbox/EffectOutbox.ts";
import type {
  ProjectionStoreV2,
  ProjectionStoreV2Error,
} from "../../projection/ProjectionStore.ts";
import {
  delegatedTaskAwaitsWork,
  delegatedTaskResultRun,
  delegatedTaskRuns,
  runOutcome,
} from "../../policy/messages/RestartBackgroundNote.ts";
import type { ThreadCommandExecutor } from "../../kernel/ThreadCommandExecutor.ts";
import {
  contextSourcePointForRun,
  type DelegatedChildControls,
  reportRunsRead,
} from "../thread/contextTransferState.ts";
import type { OrchestratorV2DispatchResult } from "../../kernel/writeAuthority.ts";
import type { OrchestratorV2Error } from "../../kernel/commandErrors.ts";
import {
  delegatedCompletionPlanEvents,
  type makeCompletionCohort,
  type WriteSystemEvents,
} from "./completionCohort.ts";
import { makeDelegationRecords } from "./delegationRecords.ts";
import { isWorkerDelegationId } from "../../binding/workerCausality.ts";

export function delegatedTaskTerminalStatus(
  status: ExecutionRun["status"],
): ExecutionSubagent["status"] | null {
  switch (status) {
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return status;
    case "rolled_back":
      return "cancelled";
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return null;
  }
}

function nonTerminalSubagentStatus(
  childRun: ExecutionRun,
  userStopHeld: boolean,
): ExecutionSubagent["status"] {
  if (childRun.status === "queued") {
    return childRun.queueHeld === true || userStopHeld ? "idle" : "pending";
  }
  return childRun.status === "waiting" ? "waiting" : "running";
}

function terminalTask(
  task: ExecutionSubagent,
  childRun: ExecutionRun,
  status: ExecutionSubagent["status"],
  result: string | null,
  now: DateTime.Utc,
  cancelled: boolean,
): ExecutionSubagent {
  return {
    ...task,
    providerThreadId: childRun.providerThreadId,
    status,
    result,
    completedAt: now,
    updatedAt: now,
    // The cancelling parent gets no wake, and the task records the run it settled from.
    ...(cancelled
      ? {
          cancelledRunId: childRun.id,
          completionDelivery: { state: "disposed" as const, observedByRunId: null },
        }
      : {}),
  };
}

export interface SubagentFinalizationDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocatorV2["Service"];
  readonly effectOutbox: ExecutionOutbox["Service"];
  readonly threadDispatch: ThreadCommandExecutor["Service"];
  readonly writeSystemEvents: WriteSystemEvents;
  readonly planDelegatedCompletionDelivery: ReturnType<
    typeof makeCompletionCohort
  >["planDelegatedCompletionDelivery"];
  readonly offerDelegatedCompletionDelivery: (
    threadId: ThreadId,
    parentRunId: RunId,
  ) => Effect.Effect<void, ProjectionStoreV2Error>;
  readonly dispatchWithReceiptEffect: (
    command: ExecutionServerCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly dispatchWithReceipt: (
    command: ExecutionServerCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}

function restartContinuationReader(effectOutbox: ExecutionOutbox["Service"]) {
  const awaitsRestartContinuation = (run: ExecutionRun) =>
    effectOutbox.isUnsettled(restartContinuationEffectId(run.id));

  const childAwaitsRestartContinuation = (
    runs: ReadonlyArray<ExecutionRun>,
    resultRun: ExecutionRun,
    settledContinuationOf?: RunId,
  ) =>
    Effect.forEach(
      runs.filter(
        (run) =>
          run.id !== settledContinuationOf &&
          (run.id === resultRun.id || runRanAfter(run, resultRun)),
      ),
      awaitsRestartContinuation,
    ).pipe(Effect.map((pending) => pending.includes(true)));
  return { awaitsRestartContinuation, childAwaitsRestartContinuation };
}

type FinalizationContext = SubagentFinalizationDeps &
  ReturnType<typeof makeDelegationRecords> &
  ReturnType<typeof restartContinuationReader>;

function makeSessionRelease({
  threadDispatch,
  readDelegatedChildControls,
  projectionStore,
  dispatchWithReceiptEffect,
}: FinalizationContext) {
  // A finished delegate otherwise keeps its provider process until the idle timeout. Callers hold
  // the parent lock; the child lock orders this after any follow-up that started a run meanwhile.
  return Effect.fn("Orchestrator.releaseFinishedDelegateSessions")(
    function* (childThreadId: ThreadId, resultRunId: RunId, taskId: NodeId) {
      yield* threadDispatch.withLock(
        childThreadId,
        Effect.gen(function* () {
          const { controls: child, progress } = yield* readDelegatedChildControls(childThreadId, [
            taskId,
          ]);
          // Unawaited background tasks still allow a result but die with the process; the idle
          // timer keeps their process pinned.
          if (
            progress.state !== "result_available" ||
            child.providerThreads.some((thread) => (thread.pendingBackgroundTasks ?? []).length > 0)
          )
            return;
          const { providerSessions } = yield* projectionStore.getThreadRecords(childThreadId, [
            "providerSessions",
          ]);
          for (const session of providerSessions) {
            if (session.status === "stopped" || session.status === "error") continue;
            yield* dispatchWithReceiptEffect({
              type: "provider-session.detach",
              commandId: CommandId.make(
                `command:system:delegated-task-release:${resultRunId}:${session.id}`,
              ),
              threadId: childThreadId,
              providerSessionId: session.id,
              reason: "Delegated task finished.",
            });
          }
        }),
      );
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to release a finished delegate's provider session", { cause }),
    ),
  );
}

// Progress updates share the finalization span.
const syncNonTerminalSubagentStatus = Effect.fnUntraced(function* (
  writeSystemEvents: WriteSystemEvents,
  parentThreadId: ThreadId,
  childRun: ExecutionRun,
  task: ExecutionSubagent,
  syncRunId: RunId | undefined,
  userStopHeld: boolean,
) {
  if (
    childRun.delegatedTaskId === undefined ||
    (syncRunId !== undefined && childRun.id !== syncRunId)
  )
    return;
  const status = nonTerminalSubagentStatus(childRun, userStopHeld);
  if (task.result !== null || task.status === status) return;
  const now = yield* DateTime.now;
  yield* writeSystemEvents([
    {
      threadId: parentThreadId,
      ...(task.runId === null ? {} : { runId: task.runId }),
      nodeId: task.id,
      providerInstanceId: task.providerInstanceId,
      occurredAt: now,
      type: "subagent.updated",
      payload: { ...task, status, completedAt: null, updatedAt: now },
    },
  ]);
});

type TaskOptions = {
  readonly settledContinuationOf?: RunId;
  readonly syncRunId?: RunId;
  readonly task: ExecutionSubagent;
  readonly resultRun?: ExecutionRun;
};

function* resolveTaskRun(
  { writeSystemEvents, childAwaitsRestartContinuation }: FinalizationContext,
  childControls: DelegatedChildControls,
  options: TaskOptions,
) {
  const childThreadId = childControls.thread.id;
  const forkedFrom = childControls.thread.forkedFrom;
  const parentThreadId = childControls.thread.lineage.parentThreadId;
  if (
    childControls.thread.lineage.relationshipToParent !== "subagent" ||
    parentThreadId === null ||
    forkedFrom?.type !== "node"
  )
    return;
  const taskRuns = delegatedTaskRuns(childControls, options.task.id);
  const childRun =
    taskRuns.length === 0
      ? options.task.id === forkedFrom.nodeId
        ? options.resultRun
        : undefined
      : delegatedTaskResultRun(taskRuns);
  if (childRun === undefined) return;
  const outcome = runOutcome(childRun);
  const terminalStatus = delegatedTaskTerminalStatus(outcome);
  if (terminalStatus === null) {
    yield* syncNonTerminalSubagentStatus(
      writeSystemEvents,
      parentThreadId,
      childRun,
      options.task,
      options.syncRunId,
      childControls.thread.queuePause?.hold != null,
    );
    return;
  }
  // A follow-up ends with the work it awaits, as the original task does. A cancelled task
  // does not wait for the background work its cancel is stopping.
  if (
    delegatedTaskAwaitsWork(
      taskRuns,
      options.task.cancelledRunId === undefined
        ? childControls
        : { subagents: childControls.subagents, providerThreads: [] },
    )
  )
    return;
  if (
    yield* childAwaitsRestartContinuation(
      taskRuns.length === 0 ? childControls.runs : taskRuns,
      childRun,
      options?.settledContinuationOf,
    )
  )
    return;

  return { childThreadId, parentThreadId, forkedFrom, childRun, outcome, terminalStatus };
}

function* readTaskResult(
  context: FinalizationContext,
  childControls: DelegatedChildControls,
  options: TaskOptions,
) {
  const { projectionStore, readAllDelegatedChildControls } = context;
  const resolved = yield* resolveTaskRun(context, childControls, options);
  if (!resolved) return;
  const { childThreadId, parentThreadId, forkedFrom, childRun } = resolved;
  let { outcome, terminalStatus } = resolved;
  // A run queued behind the report can end the task without saying anything.
  const reportFrom = { ...childRun, status: outcome };
  let reportRuns = delegatedTaskReportRuns(childControls, reportFrom);
  if (!reportRunsRead(childControls, reportFrom, reportRuns)) {
    reportRuns = delegatedTaskReportRuns(
      yield* readAllDelegatedChildControls(childThreadId),
      reportFrom,
    );
  }
  const resultRunIds = [childRun.id, ...reportRuns.map((run) => run.id)];
  const childResult = yield* projectionStore.getThreadRecords(
    childThreadId,
    ["messages", "turnItems", "providerTurns", "attempts"],
    {
      messageRoles: ["assistant"],
      messageRunIds: resultRunIds,
      turnItemRunIds: resultRunIds,
      turnItemTypes: [...SUBAGENT_RESULT_TURN_ITEM_TYPES, "run_interrupt_request"],
      providerTurnAttemptIds: [childRun, ...reportRuns].flatMap((run) => run.activeAttemptId ?? []),
      attemptIds: childRun.activeAttemptId === null ? [] : [childRun.activeAttemptId],
    },
  );
  // A steered run's attempt can point at a provider turn that another attempt started.
  const attemptTurnId = childResult.attempts[0]?.providerTurnId;
  const steeredTurns =
    attemptTurnId == null ||
    childResult.providerTurns.some((turn) => turn.runAttemptId === childRun.activeAttemptId)
      ? []
      : (yield* projectionStore.getThreadRecords(childThreadId, ["providerTurns"], {
          providerTurnIds: [attemptTurnId],
        })).providerTurns;
  const childProjection = {
    ...childControls,
    runs: reportRuns,
    messages: childResult.messages,
    turnItems: childResult.turnItems,
    providerTurns: [...childResult.providerTurns, ...steeredTurns],
    attempts: childResult.attempts,
  };
  const parentTask = yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
    subagentIds: [options.task.id],
  });
  const task = parentTask.subagents.find(
    (candidate) =>
      candidate.id === options.task.id &&
      candidate.origin === "app_owned" &&
      candidate.childThreadId === childThreadId,
  );
  if (task === undefined) return;
  // A cancelled task's completed run ends it interrupted, as does one whose provider turn its
  // parent's Stop interrupted to kill background work. Stop's marker on an idle run names no
  // provider turn and interrupted nothing.
  const cancelled = task.cancelledRunId === childRun.id;
  const stopped =
    task.completionDelivery?.state === "disposed" &&
    childResult.turnItems.some(
      (item) =>
        item.runId === childRun.id &&
        item.type === "run_interrupt_request" &&
        item.providerTurnId !== null,
    );
  if ((cancelled || stopped) && terminalStatus === "completed")
    outcome = terminalStatus = "interrupted";
  // Every result the child sent is among its own transfers, far fewer than the parent's.
  const childTransfers = yield* projectionStore.getThreadRecords(childThreadId, [
    "contextTransfers",
  ]);
  const existingResultTransfer = childTransfers.contextTransfers.find(
    (transfer) =>
      transfer.type === "subagent_result" &&
      transfer.sourceThreadId === childThreadId &&
      transfer.targetThreadId === parentThreadId &&
      (transfer.sourcePoint.runId === childRun.id ||
        (options.task.id === forkedFrom.nodeId && transfer.sourcePoint.runId === undefined)),
  );
  if (existingResultTransfer !== undefined) return;

  return {
    childThreadId,
    parentThreadId,
    childRun,
    childProjection,
    task,
    cancelled,
    outcome,
    terminalStatus,
  };
}

function makeTaskFinalization(context: FinalizationContext) {
  const {
    idAllocator,
    writeSystemEvents,
    planDelegatedCompletionDelivery,
    readDelegatedCompletionPlanRecords,
    offerDelegatedCompletionDelivery,
  } = context;
  const releaseFinishedDelegateSessions = makeSessionRelease(context);
  /**
   * Callers must hold the parent thread's dispatch lock: wake-policy updates the same
   * subagent row with full-row payloads, so unserialized writers clobber policy or terminal status.
   */
  return Effect.fn("Orchestrator.finalizeAppOwnedSubagentTask")(function* (
    childControls: DelegatedChildControls,

    options: TaskOptions,
  ) {
    const pending = yield* readTaskResult(context, childControls, options);
    if (!pending) return;
    const {
      childThreadId,
      parentThreadId,
      childRun,
      childProjection,
      task,
      cancelled,
      outcome,
      terminalStatus,
    } = pending;
    const now = yield* DateTime.now;
    const result = subagentResultForRun(childProjection, { ...childRun, status: outcome });
    const resultText = result.text;
    const { parentRun, ...parentProjection } = yield* readDelegatedCompletionPlanRecords(
      parentThreadId,
      task,
    );
    const updatedTask = terminalTask(task, childRun, terminalStatus, resultText, now, cancelled);
    const completionPlan = yield* planDelegatedCompletionDelivery({
      parentProjection,
      parentRun,
      task,
      updatedTask,
      now,
    });
    const resultTransfer: ExecutionContextTransfer = {
      id: yield* idAllocator.allocate.contextTransfer({
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        type: "subagent_result",
      }),
      type: "subagent_result",
      sourceThreadId: childThreadId,
      targetThreadId: parentThreadId,
      sourcePoint: {
        ...contextSourcePointForRun(childProjection, childRun),
        ...(result.turnItemId === null ? {} : { turnItemId: result.turnItemId }),
      },
      basePoint: null,
      sourceProviderInstanceId: childRun.providerInstanceId,
      targetProviderInstanceId:
        parentRun?.providerInstanceId ?? parentProjection.thread.providerInstanceId,
      targetRunId: parentRun?.id ?? null,
      status: "consumed",
      resolution: null,
      createdBy: "system",
      error: null,
      createdAt: now,
      updatedAt: now,
      consumedAt: now,
    };

    yield* writeSystemEvents(
      [
        {
          type: "subagent.updated",
          threadId: parentThreadId,
          ...(task.runId === null ? {} : { runId: task.runId }),
          nodeId: task.id,
          driver: task.driver,
          occurredAt: now,
          payload: completionPlan.task,
        },
        ...delegatedCompletionPlanEvents(
          parentThreadId,
          completionPlan,
          parentProjection.thread.providerInstanceId,
          now,
        ),
        {
          type: "context-transfer.created",
          threadId: parentThreadId,
          ...(parentRun === undefined ? {} : { runId: parentRun.id }),
          providerInstanceId: childRun.providerInstanceId,
          occurredAt: now,
          payload: resultTransfer,
        },
      ],
      [],
      { updateDelegatedCompletionOnly: true },
    );
    yield* releaseFinishedDelegateSessions(childThreadId, childRun.id, task.id);

    if (completionPlan.offer && completionPlan.parentRun !== undefined) {
      yield* offerDelegatedCompletionDelivery(parentThreadId, completionPlan.parentRun.id);
    }
  });
}

function* dismissTaskQuestions(
  { projectionStore, dispatchWithReceipt }: FinalizationContext,
  childThreadId: ThreadId,
  childControls: DelegatedChildControls,
  resultRun: ExecutionRun,
) {
  // Callers hold the parent lock; dismiss takes the child lock, as follow-up intake does.
  const { runtimeRequests } = yield* projectionStore.getThreadRecords(childThreadId, [
    "runtimeRequests",
  ]);
  const pendingQuestions = runtimeRequests.filter(
    (request) =>
      request.status === "pending" &&
      request.kind === "user_input" &&
      request.responseCapability.type === "message",
  );
  if (pendingQuestions.length === 0) return;
  const { nodes } = yield* projectionStore.getThreadRecords(childThreadId, ["nodes"]);
  const resultRunIds = new Set<RunId>();
  let run: ExecutionRun | undefined = resultRun;
  while (run !== undefined && !resultRunIds.has(run.id)) {
    resultRunIds.add(run.id);
    const previousRunId: RunId | undefined = run.restartContinuationOfRunId;
    run =
      previousRunId === undefined
        ? undefined
        : (childControls.runs.find((candidate) => candidate.id === previousRunId) ??
          (yield* projectionStore.getRun(childThreadId, previousRunId)));
  }
  for (const request of pendingQuestions) {
    if (
      !nodes.some(
        (node) => node.id === request.nodeId && node.runId !== null && resultRunIds.has(node.runId),
      )
    )
      continue;
    yield* dispatchWithReceipt({
      type: "thread.user-input.dismiss",
      commandId: CommandId.make(`command:system:delegated-task-question:${request.id}`),
      threadId: childThreadId,
      requestId: request.id,
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Failed to dismiss task question", {
          requestId: request.id,
          cause,
        }),
      ),
    );
  }
}

export function makeSubagentFinalization(deps: SubagentFinalizationDeps) {
  const context = {
    ...deps,
    ...restartContinuationReader(deps.effectOutbox),
    ...makeDelegationRecords(deps.projectionStore),
  };
  const {
    projectionStore,
    readDelegatedChildControls,
    awaitsRestartContinuation,
    childAwaitsRestartContinuation,
  } = context;
  const finalizeAppOwnedSubagentTask = makeTaskFinalization(context);
  const finalizeAppOwnedSubagent = Effect.fn("Orchestrator.finalizeAppOwnedSubagent")(function* (
    childThreadId: ThreadId,
    options?: { readonly settledContinuationOf?: RunId; readonly syncRunId?: RunId },
  ) {
    const thread = yield* projectionStore.getThread(childThreadId);
    const parentThreadId = thread.lineage.parentThreadId;
    const forkedFrom = thread.forkedFrom;
    // WorkAttempt settlement reserves product completion from durable execution evidence.
    if (forkedFrom?.type === "node" && isWorkerDelegationId(forkedFrom.nodeId)) return;
    if (
      thread.lineage.relationshipToParent !== "subagent" ||
      parentThreadId === null ||
      forkedFrom?.type !== "node"
    )
      return;
    const child = yield* projectionStore.getThreadRecords(childThreadId, ["contextTransfers"]);
    // Each task of this child names it, so the parent's other tasks stay unread.
    const parent = yield* projectionStore.getThreadRecords(parentThreadId, ["subagents"], {
      subagentChildThreadIds: [childThreadId],
    });
    const resultSent = child.contextTransfers.some(
      (transfer) =>
        transfer.type === "subagent_result" &&
        transfer.sourceThreadId === childThreadId &&
        transfer.targetThreadId === parentThreadId,
    );
    const openTasks = parent.subagents.filter(
      (task) =>
        task.origin === "app_owned" &&
        task.childThreadId === childThreadId &&
        !(task.result !== null && resultSent),
    );
    const { controls: childControls, progress } = yield* readDelegatedChildControls(
      childThreadId,
      openTasks.map((task) => task.id),
    );
    const cancelAwaitsWork = progress.state === "working" && !progress.onlyAwaitsUserRun;
    for (const task of openTasks) {
      // A cancelled task does not wait for the work its cancel is stopping.
      const cancelled = task.cancelledRunId !== undefined;
      if (
        task.id === forkedFrom.nodeId &&
        (cancelled ? cancelAwaitsWork : progress.state !== "result_available")
      )
        continue;
      yield* finalizeAppOwnedSubagentTask(childControls, {
        ...options,
        task,
        ...(progress.resultRun === undefined ? {} : { resultRun: progress.resultRun }),
      });
    }

    // Only the run a cancelled task settled from ends with it. The row read above has no
    // such run yet when this call settled the task, from the same result run.
    const { resultRun } = progress;
    const resultTaskId = resultRun?.delegatedTaskId ?? forkedFrom.nodeId;
    const resultTask = parent.subagents.find((task) => task.id === resultTaskId);
    const taskCancelled =
      resultTask?.cancelledRunId !== undefined && resultTask.cancelledRunId === resultRun?.id;
    if (
      resultRun === undefined ||
      (taskCancelled ? cancelAwaitsWork : progress.state !== "result_available")
    )
      return;
    const status = delegatedTaskTerminalStatus(runOutcome(resultRun));
    if (status !== "interrupted" && status !== "cancelled" && !taskCancelled) return;
    if (
      yield* childAwaitsRestartContinuation(
        childControls.runs,
        resultRun,
        options?.settledContinuationOf,
      )
    )
      return;

    yield* dismissTaskQuestions(context, childThreadId, childControls, resultRun);
  });

  return {
    awaitsRestartContinuation,
    childAwaitsRestartContinuation,
    finalizeAppOwnedSubagent,
  };
}
