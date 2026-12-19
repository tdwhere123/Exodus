import type { NodeId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type {
  OrchestratorMcpDelegateTaskResult,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadTimelineItem,
} from "@exodus/contracts/protocol/mcp";
import { SUBAGENT_RESULT_TURN_ITEM_TYPES } from "@exodus/provider-core/server/subagentProjection";
import { formatThreadLink } from "@exodus/shared/threadLinks";
import * as Effect from "effect/Effect";

import { isWorkerDelegationId } from "../../../execution/binding/workerCausality.ts";
import { delegatedTaskRun } from "../../../execution/engine/policy/messages/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as PeerForwarding from "../../../host/connection/peer/PeerForwarding.ts";
import type { RemoteDelegation } from "../../../host/connection/peer/RemoteDelegation.ts";
import {
  type McpInvocationScope,
  type McpThreadInvocationScope,
  requireThreadScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import type { WorkerTaskQuery } from "../../../work/item/workerTaskQuery.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import { errorMessage, failure, threadManagementFailure } from "../access/threadAccess.ts";
import { stableCommandId } from "./threadControl.ts";
import {
  directAppOwnedChildTasks,
  directChildTaskIds,
  formatTaskNotFoundMessage,
  isTerminalTaskStatus,
  pageIncludesTerminalTaskResult,
  projectLocalTaskResult,
  projectProductWorkerTask,
  taskResultTransfer,
} from "./workerTaskProjection.ts";

export interface WorkerTaskStatusDependencies {
  readonly productWorkers?: WorkerTaskQuery["Service"];
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadRecords" | "dispatch" | "loadDelegatedTaskView"
  >;
  readonly callerContext: Pick<
    ReturnType<typeof makeCallerContext>,
    "requireCapability" | "loadThreadRecords" | "loadCallerRecords"
  >;
  readonly remoteDelegation: Pick<RemoteDelegation["Service"], "runStatus">;
  readonly loadTasks: (
    threadId: ThreadId,
    taskIds: ReadonlyArray<NodeId>,
  ) => Effect.Effect<ReadonlyArray<OrchestrationV2Subagent>, OrchestratorMcpFailure>;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
}

const readPublishedTaskResult = Effect.fn("OrchestratorMcpService.readPublishedTaskResult")(
  function* (
    threadManagement: WorkerTaskStatusDependencies["threadManagement"],
    input: {
      readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
      readonly target: Pick<
        OrchestrationV2ThreadProjection,
        "thread" | "runs" | "providerTurns" | "contextTransfers"
      >;
      readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
    },
    task: OrchestrationV2Subagent,
  ) {
    const transfer = taskResultTransfer(input.parent.thread.id, input.target, task);
    const resultRunId = transfer?.sourcePoint.runId ?? delegatedTaskRun(input.target, task)?.id;
    const resultRunIds = resultRunId === undefined ? [] : [resultRunId];
    const resultRecords = yield* threadManagement
      .getThreadRecords(input.target.thread.id, ["messages", "turnItems"], {
        messageRoles: ["assistant"],
        messageRunIds: resultRunIds,
        turnItemRunIds: resultRunIds,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
      })
      .pipe(Effect.mapError(threadManagementFailure));
    if (
      pageIncludesTerminalTaskResult({
        parentThreadId: input.parent.thread.id,
        items: input.items,
        task,
        target: { ...input.target, ...resultRecords },
      })
    )
      return { resultRunId };
  },
);

const taskNotFoundWith = Effect.fn("OrchestratorMcpService.taskNotFound")(function* (
  loadThreadRecords: WorkerTaskStatusDependencies["callerContext"]["loadThreadRecords"],
  scope: McpThreadInvocationScope,
  taskId: NodeId,
): Effect.fn.Return<never, OrchestratorMcpFailure> {
  const { subagents } = yield* loadThreadRecords(scope.thread.threadId, ["subagents"], {
    omitSettledSubagents: true,
  });
  return yield* failure(
    "task_not_found",
    formatTaskNotFoundMessage(scope.thread.threadId, subagents).replace("%s", taskId),
  );
});

const acknowledgeTaskResultWith = Effect.fnUntraced(function* (
  deps: Pick<WorkerTaskStatusDependencies, "threadManagement" | "requestKey"> &
    Pick<WorkerTaskStatusDependencies["callerContext"], "loadCallerRecords">,
  scope: McpThreadInvocationScope,
  task: OrchestrationV2Subagent,
  operation = "task-status-acknowledge",
) {
  if (
    task.completionWake === "never" ||
    task.completionDelivery?.state === "acknowledged" ||
    task.completionDelivery?.state === "disposed"
  ) {
    return;
  }
  const parentProjection = yield* deps.loadCallerRecords(scope.thread.threadId, ["runs"]);
  const observingRun = ThreadManagementService.latestActiveRun({
    runs: parentProjection.runs.filter(
      (run) => run.providerInstanceId === scope.thread.providerInstanceId,
    ),
  });
  const acknowledgementRequestKey = yield* deps.requestKey(undefined);
  yield* deps.threadManagement
    .dispatch({
      type: "delegated_task.completion-delivery.acknowledge",
      commandId: stableCommandId({ scope, requestKey: acknowledgementRequestKey, operation }),
      parentThreadId: scope.thread.threadId,
      taskId: task.id,
      observedByRunId: observingRun?.id ?? null,
    })
    .pipe(
      Effect.mapError((error) =>
        failure(
          "orchestration_error",
          `Unable to acknowledge delegated task ${task.id}: ${errorMessage(error)}`,
        ),
      ),
    );
});

const readRemoteTaskWith = Effect.fn("OrchestratorMcpService.readRemoteTask")(function* (
  deps: Pick<WorkerTaskStatusDependencies, "remoteDelegation" | "threadManagement" | "requestKey"> &
    Pick<WorkerTaskStatusDependencies["callerContext"], "loadCallerRecords">,
  scope: McpThreadInvocationScope,
  task: OrchestrationV2Subagent,
  acknowledgeTerminal: boolean,
): Effect.fn.Return<OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure> {
  yield* PeerForwarding.assertForwardable(scope);
  const status: OrchestratorMcpDelegateTaskResult["status"] =
    task.result === null
      ? (yield* deps.remoteDelegation.runStatus(scope, task)) === "starting"
        ? "starting"
        : "running"
      : task.status === "completed" ||
          task.status === "failed" ||
          task.status === "cancelled" ||
          task.status === "interrupted"
        ? task.status
        : "completed";
  const terminal = isTerminalTaskStatus(status);
  if (acknowledgeTerminal && terminal) {
    yield* acknowledgeTaskResultWith(deps, scope, task);
  }
  return {
    taskId: task.id,
    childThreadId: null,
    ...(task.remoteChild === undefined
      ? {}
      : {
          remoteChild: task.remoteChild,
          link: formatThreadLink(task.remoteChild, task.remoteChild.title),
        }),
    childRunId: null,
    childNodeId: task.id,
    status,
    workState: terminal ? "result_available" : "working",
    hasPendingChildRuns: false,
    providerInstanceId: task.providerInstanceId,
    model: task.model,
    executedModel: task.executedModel ?? null,
    summary: task.result,
    resultContextTransferId: null,
    latestTerminalRunId: null,
    latestTerminalStatus: terminal
      ? (status as OrchestratorMcpDelegateTaskResult["latestTerminalStatus"])
      : null,
    latestTerminalSummary: terminal ? task.result : null,
    latestTerminalResultContextTransferId: null,
    hasPendingQuestion: false,
    pendingApproval: null,
    waitTimedOut: false,
  } satisfies OrchestratorMcpDelegateTaskResult;
});

const readProductTask = Effect.fn("OrchestratorMcpService.readProductTask")(function* (
  scope: McpThreadInvocationScope,
  taskId: NodeId,
  productWorkers: WorkerTaskQuery["Service"],
  threadManagement: WorkerTaskStatusDependencies["threadManagement"],
  requestKey: WorkerTaskStatusDependencies["requestKey"],
) {
  const worker = yield* productWorkers
    .read(taskId, scope.thread)
    .pipe(Effect.mapError(() => failure("orchestration_error", "Unable to read Worker task.")));
  if (worker.kind === "denied") {
    return yield* failure("task_not_found", `No delegated task with id ${taskId} is available.`);
  }
  if (worker.kind === "worker") {
    const response = projectProductWorkerTask(scope, taskId, worker);
    if (worker.summary !== null && scope.thread.execution !== undefined) {
      const acknowledgementRequestKey = yield* requestKey(undefined);
      yield* threadManagement
        .dispatch({
          type: "delegated_task.completion-delivery.acknowledge",
          commandId: stableCommandId({
            scope,
            requestKey: acknowledgementRequestKey,
            operation: "task-status-acknowledge",
          }),
          parentThreadId: scope.thread.threadId,
          taskId,
          observedByRunId: scope.thread.execution.runId,
        })
        .pipe(Effect.mapError(threadManagementFailure));
    }
    return response;
  }
});

/** Worker wake and thread-read acknowledgement helpers for task status reads. */
export const makeWorkerTaskStatus = ({
  threadManagement,
  callerContext: { requireCapability, loadThreadRecords, loadCallerRecords },
  remoteDelegation,
  loadTasks,
  requestKey,
  productWorkers,
}: WorkerTaskStatusDependencies) => {
  const ackDeps = { threadManagement, loadCallerRecords, requestKey };
  const acknowledgeReadTaskResults = Effect.fnUntraced(function* (input: {
    readonly scope: McpThreadInvocationScope;
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: Pick<
      OrchestrationV2ThreadProjection,
      "thread" | "runs" | "providerTurns" | "contextTransfers"
    >;
    readonly items: ReadonlyArray<OrchestratorMcpThreadTimelineItem>;
    readonly returnedRunIds: ReadonlySet<RunId | null>;
    readonly readPastEnd: boolean;
  }) {
    const tasks = directAppOwnedChildTasks(
      {
        thread: input.parent.thread,
        subagents: yield* loadTasks(
          input.parent.thread.id,
          directChildTaskIds(input.target, input.returnedRunIds),
        ),
      },
      input.target,
      input.returnedRunIds,
    );
    if (tasks.length === 0 || input.readPastEnd) return;
    for (const task of tasks) {
      if (task.completionWake === "never" && input.scope.thread.execution === undefined) continue;
      const page = yield* readPublishedTaskResult(threadManagement, input, task);
      if (page === undefined) continue;
      if (task.completionWake === "never" || isWorkerDelegationId(task.id)) {
        if (page.resultRunId === undefined || productWorkers === undefined) continue;
        const observed = yield* productWorkers
          .observePage(task.id, page.resultRunId, input.scope.thread)
          .pipe(
            Effect.mapError(() =>
              failure("orchestration_error", "Unable to record Worker result observation."),
            ),
          );
        if (observed === null) continue;
      }
      if (task.completionWake !== "never") {
        yield* acknowledgeTaskResultWith(ackDeps, input.scope, task, "thread-read-acknowledge");
      }
    }
  });

  const taskStatus = Effect.fn("OrchestratorMcpService.taskStatus")(function* (
    callerScope: McpInvocationScope,
    taskId: NodeId,
  ) {
    const scope = yield* requireThreadScope(callerScope, "task_status");
    yield* requireCapability(scope);
    if (productWorkers !== undefined) {
      const product = yield* readProductTask(
        scope,
        taskId,
        productWorkers,
        threadManagement,
        requestKey,
      );
      if (product !== undefined) return product;
    }
    const view = yield* threadManagement
      .loadDelegatedTaskView({ parentThreadId: scope.thread.threadId, taskId })
      .pipe(Effect.mapError(threadManagementFailure));
    if (view === null) {
      if (productWorkers === undefined && isWorkerDelegationId(taskId)) {
        return yield* failure("orchestration_error", "Product Worker query is unavailable.");
      }
      return yield* taskNotFoundWith(loadThreadRecords, scope, taskId);
    }
    const task = view.task;
    const childThreadId = view.childThreadId;
    if (
      childThreadId === null ||
      view.childControls === undefined ||
      view.resultRecords === undefined
    ) {
      return yield* readRemoteTaskWith(
        { remoteDelegation, threadManagement, loadCallerRecords, requestKey },
        scope,
        task,
        true,
      );
    }
    if (isWorkerDelegationId(taskId)) {
      return yield* failure("task_not_found", "No local Worker attempt is available.");
    }
    const response = projectLocalTaskResult({
      scope,
      task,
      childThreadId,
      childControls: view.childControls,
      resultRecords: view.resultRecords,
      childRun: view.childRun,
      taskResultRun: view.taskResultRun,
      taskWorkState: view.taskWorkState ?? "working",
      heldForRestart: view.heldForRestart === true,
      terminalRun: view.terminalRun,
      reportRuns: view.reportRuns ?? [],
      waitTimedOut: false,
    });
    if (isTerminalTaskStatus(response.status)) {
      yield* acknowledgeTaskResultWith(ackDeps, scope, task, "task-status-acknowledge");
    }
    return response;
  });

  return { taskStatus, acknowledgeReadTaskResults };
};
