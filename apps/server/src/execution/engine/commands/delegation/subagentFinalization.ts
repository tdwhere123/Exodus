import {
  CommandId,
  type NodeId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ContextTransfer,
  OrchestrationV2DomainEvent,
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import {
  delegatedTaskProgress,
  delegatedTaskReportRuns,
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@exodus/provider-core/server/subagentProjection";
import { runRanAfter } from "@exodus/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { EffectOutboxV2 } from "../../journal/EffectOutbox.ts";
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
import type { ThreadCommandExecutor } from "../../../kernel/ThreadCommandExecutor.ts";
import {
  contextSourcePointForRun,
  type DelegatedChildControls,
  ranSince,
  reportRunsRead,
} from "../thread/contextTransferState.ts";
import type { OrchestratorV2DispatchResult } from "../router/dispatchPlan.ts";
import type { OrchestratorV2Error } from "../router/errors.ts";
import {
  delegatedCompletionPlanEvents,
  type makeCompletionCohort,
  type WriteSystemEvents,
} from "./completionCohort.ts";
import { isWorkerDelegationId } from "../../../binding/workerCausality.ts";

const DELEGATED_CHILD_RUN_WINDOW = 20;

export function delegatedTaskTerminalStatus(
  status: OrchestrationV2Run["status"],
): OrchestrationV2Subagent["status"] | null {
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

// A waiting run has ended its turn, so its task waits only on the work it left.
export const progressAfterTurn = (child: Parameters<typeof delegatedTaskProgress>[0]) =>
  delegatedTaskProgress({
    ...child,
    runs: child.runs.map((run) =>
      run.status === "waiting" ? { ...run, status: "completed" as const } : run,
    ),
  });

function parentNodeAndTurnItemEvents(input: {
  readonly threadId: ThreadId;
  readonly node: OrchestrationV2ExecutionNode | undefined;
  readonly item: OrchestrationV2TurnItem | undefined;
  readonly status: OrchestrationV2Subagent["status"];
  readonly completedAt: DateTime.Utc | null;
  readonly now: DateTime.Utc;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly driver?: ProviderDriverKind;
  readonly providerThreadId?: OrchestrationV2ExecutionNode["providerThreadId"];
  readonly resultText?: string | null;
}): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> {
  const { node, item, status, completedAt, now, driver, providerInstanceId } = input;
  const env = {
    threadId: input.threadId,
    ...(driver === undefined ? {} : { driver }),
    ...(providerInstanceId === undefined ? {} : { providerInstanceId }),
    occurredAt: now,
  };
  return [
    ...(node === undefined
      ? []
      : [
          {
            ...env,
            type: "node.updated" as const,
            ...(node.runId === null ? {} : { runId: node.runId }),
            nodeId: node.id,
            payload: {
              ...node,
              status,
              ...(input.providerThreadId === undefined
                ? {}
                : { providerThreadId: input.providerThreadId }),
              completedAt,
            },
          },
        ]),
    ...(item === undefined
      ? []
      : [
          {
            ...env,
            type: "turn-item.updated" as const,
            ...(item.runId === null ? {} : { runId: item.runId }),
            ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
            payload: {
              ...item,
              status,
              ...(input.resultText === undefined ? {} : { result: input.resultText }),
              completedAt,
              updatedAt: now,
            } as OrchestrationV2TurnItem,
          },
        ]),
  ];
}

function nonTerminalSubagentStatus(
  childRun: OrchestrationV2Run,
  userStopHeld: boolean,
): OrchestrationV2Subagent["status"] {
  if (childRun.status === "queued") {
    return childRun.queueHeld === true || userStopHeld ? "idle" : "pending";
  }
  return childRun.status === "waiting" ? "waiting" : "running";
}

function terminalTask(
  task: OrchestrationV2Subagent,
  childRun: OrchestrationV2Run,
  status: OrchestrationV2Subagent["status"],
  result: string | null,
  now: DateTime.Utc,
  cancelled: boolean,
): OrchestrationV2Subagent {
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
  readonly effectOutbox: EffectOutboxV2["Service"];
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
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
  readonly dispatchWithReceipt: (
    command: OrchestrationV2ServerCommand,
  ) => Effect.Effect<OrchestratorV2DispatchResult, OrchestratorV2Error>;
}

function restartContinuationReader(effectOutbox: EffectOutboxV2["Service"]) {
  const awaitsRestartContinuation = (run: OrchestrationV2Run) =>
    effectOutbox
      .get(`effect:restart-continuation:${run.id}`)
      .pipe(
        Effect.map(
          Option.exists((effect) => effect.status === "pending" || effect.status === "running"),
        ),
      );

  const childAwaitsRestartContinuation = (
    runs: ReadonlyArray<OrchestrationV2Run>,
    resultRun: OrchestrationV2Run,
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

export function makeSubagentFinalization({
  projectionStore,
  idAllocator,
  effectOutbox,
  threadDispatch,
  writeSystemEvents,
  planDelegatedCompletionDelivery,
  offerDelegatedCompletionDelivery,
  dispatchWithReceiptEffect,
  dispatchWithReceipt,
}: SubagentFinalizationDeps) {
  const { awaitsRestartContinuation, childAwaitsRestartContinuation } =
    restartContinuationReader(effectOutbox);

  /** The parent records `planDelegatedCompletionDelivery` reads for one task: its run, and the queued wake's message, run and tasks. */
  const readDelegatedCompletionPlanRecords =
    /* The delegated task operation that calls this owns the span. */
    Effect.fnUntraced(function* (parentThreadId: ThreadId, task: OrchestrationV2Subagent) {
      const workerWake = task.completionWake === "always" && isWorkerDelegationId(task.id);
      const { thread, runs } = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["runs"],
        workerWake ? undefined : { runIds: task.runId === null ? [] : [task.runId] },
      );
      const parentRun = runs.find((run) => run.id === task.runId);
      const delivery =
        task.completionWake === "never" ? null : parentRun?.delegatedCompletion?.delivery;
      const openDeliveries = workerWake
        ? runs.flatMap((run) => run.delegatedCompletion?.delivery ?? [])
        : delivery == null
          ? []
          : [delivery];
      if (openDeliveries.length === 0) {
        return { thread, parentRun, runs: [], messages: [], subagents: [] };
      }
      const { messages } = yield* projectionStore.getThreadRecords(parentThreadId, ["messages"], {
        messageIds: [...new Set(openDeliveries.map((open) => open.messageId))],
        messageRoles: ["user"],
      });
      const { runs: deliveryRuns, subagents } = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["runs", "subagents"],
        {
          runIds: messages.flatMap((message) => (message.runId === null ? [] : [message.runId])),
          subagentIds: [...new Set([...openDeliveries.flatMap((open) => open.taskIds), task.id])],
        },
      );
      return { thread, parentRun, runs: workerWake ? runs : deliveryRuns, messages, subagents };
    });

  const readAllDelegatedChildControls = (childThreadId: ThreadId) =>
    projectionStore.getThreadRecords(
      childThreadId,
      ["runs", "messages", "subagents", "providerThreads"],
      { messageRoles: ["user"], delegatedTaskMessagesOnly: true },
    );

  const readDelegatedChildControls = Effect.fn("Orchestrator.readDelegatedChildControls")(
    function* (childThreadId: ThreadId, taskIds: ReadonlyArray<NodeId>) {
      // Progress tells a held wake from a held message the user wrote by the run's message.
      const withHeldMessages = Effect.fn("Orchestrator.readHeldRunMessages")(function* <
        A extends Omit<DelegatedChildControls, "runsFloor">,
      >(read: A) {
        const userStopHeld = read.thread.queuePause?.hold != null;
        const heldRunIds = read.runs.flatMap((run) =>
          run.status === "queued" && (run.queueHeld === true || userStopHeld) ? [run.id] : [],
        );
        if (heldRunIds.length === 0) return read;
        const { messages } = yield* projectionStore.getThreadRecords(childThreadId, ["messages"], {
          messageRoles: ["user"],
          messageRunIds: heldRunIds,
        });
        return { ...read, messages: [...read.messages, ...messages] };
      });
      const controls: DelegatedChildControls = yield* withHeldMessages(
        yield* projectionStore.getDelegatedChildControls(childThreadId, {
          taskIds,
          windowSize: DELEGATED_CHILD_RUN_WINDOW,
        }),
      );
      const progress = delegatedTaskProgress(controls);
      // The latest result may have ended before the runs read above; then read them all.
      if (
        controls.runsFloor !== undefined &&
        (progress.resultRun === undefined || !ranSince(progress.resultRun, controls.runsFloor))
      ) {
        const all = yield* withHeldMessages(yield* readAllDelegatedChildControls(childThreadId));
        return { controls: all, progress: delegatedTaskProgress(all) };
      }
      return { controls, progress };
    },
  );

  // A finished delegate otherwise keeps its provider process until the idle timeout. Callers hold
  // the parent lock; the child lock orders this after any follow-up that started a run meanwhile.
  const releaseFinishedDelegateSessions = Effect.fn("Orchestrator.releaseFinishedDelegateSessions")(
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
            // Shared processes unload their threads themselves; only a per-thread process lingers.
            if (
              session.status === "stopped" ||
              session.status === "error" ||
              session.capabilities.sessions.supportsMultipleProviderThreadsPerSession
            )
              continue;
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

  const syncNonTerminalSubagentStatus = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    childRun: OrchestrationV2Run,
    task: OrchestrationV2Subagent,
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
    const parent = yield* projectionStore.getThreadRecords(parentThreadId, ["nodes", "turnItems"], {
      nodeIds: [task.id],
      turnItemNodeIds: [task.id],
      turnItemTypes: ["subagent"],
    });
    const now = yield* DateTime.now;
    const node = parent.nodes.find((row) => row.id === task.id);
    const item = parent.turnItems.find(
      (row) => row.type === "subagent" && row.subagentId === task.id,
    );
    yield* writeSystemEvents([
      {
        threadId: parent.thread.id,
        ...(task.runId === null ? {} : { runId: task.runId }),
        nodeId: task.id,
        providerInstanceId: task.providerInstanceId,
        occurredAt: now,
        type: "subagent.updated",
        payload: { ...task, status, completedAt: null, updatedAt: now },
      },
      ...parentNodeAndTurnItemEvents({
        threadId: parent.thread.id,
        node,
        item,
        status,
        completedAt: null,
        now,
        providerInstanceId: task.providerInstanceId,
      }),
    ]);
  });

  /**
   * Callers must hold the parent thread's dispatch lock: wake-policy updates the same
   * subagent row with full-row payloads, so unserialized writers clobber policy or terminal status.
   */
  const finalizeAppOwnedSubagentTask = Effect.fn("Orchestrator.finalizeAppOwnedSubagentTask")(
    function* (
      childControls: DelegatedChildControls,
      options: {
        readonly settledContinuationOf?: RunId;
        readonly syncRunId?: RunId;
        readonly task: OrchestrationV2Subagent;
        readonly resultRun?: OrchestrationV2Run;
      },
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
      let outcome = runOutcome(childRun);
      let terminalStatus = delegatedTaskTerminalStatus(outcome);
      if (terminalStatus === null) {
        return yield* syncNonTerminalSubagentStatus(
          parentThreadId,
          childRun,
          options.task,
          options.syncRunId,
          childControls.thread.queuePause?.hold != null,
        );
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
          providerTurnAttemptIds: [childRun, ...reportRuns].flatMap(
            (run) => run.activeAttemptId ?? [],
          ),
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
      // The task's node and turn item share its id.
      const parentTask = yield* projectionStore.getThreadRecords(
        parentThreadId,
        ["subagents", "nodes", "turnItems"],
        {
          subagentIds: [options.task.id],
          nodeIds: [options.task.id],
          turnItemNodeIds: [options.task.id],
          turnItemTypes: ["subagent"],
        },
      );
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

      const now = yield* DateTime.now;
      const result = subagentResultForRun(childProjection, { ...childRun, status: outcome });
      const resultText = isWorkerDelegationId(task.id)
        ? `Worker ended with status ${terminalStatus}.`
        : result.text;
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
      const resultTransfer: OrchestrationV2ContextTransfer = {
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
          ...parentNodeAndTurnItemEvents({
            threadId: parentThreadId,
            node: parentTask.nodes.find((candidate) => candidate.id === task.id),
            item: parentTask.turnItems.find(
              (candidate) => candidate.type === "subagent" && candidate.subagentId === task.id,
            ),
            status: terminalStatus,
            completedAt: now,
            now,
            driver: task.driver,
            providerThreadId: childRun.providerThreadId,
            resultText,
          }),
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
    },
  );

  const finalizeAppOwnedSubagent = Effect.fn("Orchestrator.finalizeAppOwnedSubagent")(function* (
    childThreadId: ThreadId,
    options?: { readonly settledContinuationOf?: RunId; readonly syncRunId?: RunId },
  ) {
    const child = yield* projectionStore.getThreadRecords(childThreadId, ["contextTransfers"]);
    const parentThreadId = child.thread.lineage.parentThreadId;
    const forkedFrom = child.thread.forkedFrom;
    if (
      child.thread.lineage.relationshipToParent !== "subagent" ||
      parentThreadId === null ||
      forkedFrom?.type !== "node"
    )
      return;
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
    let run: OrchestrationV2Run | undefined = resultRun;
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
          (node) =>
            node.id === request.nodeId && node.runId !== null && resultRunIds.has(node.runId),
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
  });

  return {
    awaitsRestartContinuation,
    childAwaitsRestartContinuation,
    finalizeAppOwnedSubagent,
  };
}
